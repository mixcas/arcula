/**
 * Plan and apply the one-off production rename of legacy Catalogue and Artwork
 * ids.
 *
 * Legacy ids are the 32-lowercase-hex primary keys minted before the short-id
 * mint existed. The rename derives each new id from the old one — its first
 * ten characters — so no old-to-new mapping table is stored. `planLegacyRename`
 * is pure and makes no database or storage call; `main` reads the rows, and
 * `--apply` copies media, then swaps the ids in one short transaction.
 *
 * The planner is deliberately separate from the CLI. `bun run test:scripts`
 * imports it without services or environment, so anything that reads
 * `DATABASE_URL` or `S3_ENDPOINT` — `apps/api/src/db.ts` and
 * `apps/api/src/storage.ts` — is imported dynamically inside `main`.
 *
 * `--cleanup` is a separate mode, never part of apply: after the database
 * snapshot's retention window it deletes only the old-key objects whose short
 * rows and new keys now exist. It changes no database row.
 *
 * Run:
 *
 *   bun scripts/legacy-id-migration.ts --dry-run
 *   bun scripts/legacy-id-migration.ts --apply --backup <path>
 *   bun scripts/legacy-id-migration.ts --cleanup \
 *     --backup-taken-at <ISO timestamp> --retention-days <n> \
 *     --confirm-retention
 */
import { statSync } from "node:fs";
import {
  ID_LENGTH,
  MINTED_ID_SHAPE_RE,
  isLegacyId,
  shortIdFromLegacy,
} from "@arcula/shared";
import {
  finalDocumentKey,
  finalPhotoKey,
  parseMediaKey,
} from "../apps/api/src/media/keys";

/** A Catalogue row the plan needs: its id and the fixed media namespace. */
export type CatalogueRow = {
  id: string;
  mediaNamespaceId: string | null;
  userId: string;
};

/** An Artwork row: its id and the Catalogue it belongs to. */
export type ArtworkRow = {
  id: string;
  catalogueId: string;
};

/** A row that names a Catalogue id. Only the id matters to the plan. */
export type CatalogueReferenceRow = { catalogueId: string };

/** A row that names an Artwork id. Only the id matters to the plan. */
export type ArtworkReferenceRow = { artworkId: string };

/** A PDF import row: its Catalogue, lifecycle state and seven-day clock. */
export type PdfImportRow = {
  catalogueId: string;
  status: string;
  expiresAt: Date;
};

/** Everything the pure planner reads. The CLI supplies it, the tests fake it. */
export type LegacyRenameInput = {
  catalogues: CatalogueRow[];
  artworks: ArtworkRow[];
  collaborators: CatalogueReferenceRow[];
  invitations: CatalogueReferenceRow[];
  accessGrants: CatalogueReferenceRow[];
  unlockAttempts: CatalogueReferenceRow[];
  selections: CatalogueReferenceRow[];
  pdfImports: PdfImportRow[];
  photos: ArtworkReferenceRow[];
  documents: ArtworkReferenceRow[];
  selectionWorks: ArtworkReferenceRow[];
  /** Final `artworks/...` keys; their Catalogue and Artwork segments can move. */
  mediaKeys: string[];
  /** Every `staging/` key, whose presence refuses the plan. */
  stagingKeys: string[];
  now: Date;
};

/** One old id and the short id derived from it. */
export type LegacyRenamePair = { oldId: string; newId: string };

/** One object to copy from the old key to the new one. */
export type MediaMove = { fromKey: string; toKey: string };

/** How many rows and objects the apply step would touch. */
export type LegacyRenameCounts = {
  catalogues: number;
  artworks: number;
  /** Artwork rows whose Catalogue id moves, including already-short works. */
  artworkCatalogueRefs: number;
  collaborators: number;
  invitations: number;
  accessGrants: number;
  unlockAttempts: number;
  selections: number;
  pdfImports: number;
  photos: number;
  documents: number;
  selectionWorks: number;
  mediaObjects: number;
};

export type LegacyRenamePlan = {
  catalogues: LegacyRenamePair[];
  artworks: LegacyRenamePair[];
  mediaMoves: MediaMove[];
  counts: LegacyRenameCounts;
};

export type LegacyRenameResult =
  { ok: true; plan: LegacyRenamePlan } | { ok: false; refusals: string[] };

/** A Catalogue or Artwork id is either minted (10 base62) or legacy (32 hex). */
const isKnownId = (id: string): boolean =>
  MINTED_ID_SHAPE_RE.test(id) || isLegacyId(id);

const TERMINAL_PDF_IMPORT_STATUSES = new Set([
  "imported",
  "failed",
  "discarded",
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/** How recent a database backup must be before apply accepts it. */
export const BACKUP_MAX_AGE_MS = DAY_MS;

/** One physical column that stores a renamed parent's id. */
export type RenameReference = {
  table: string;
  column: "collectionId" | "artworkId";
};

/**
 * Every referring column the rename must update.
 *
 * One source of truth: the planner's collision check, the locked-table set, the
 * transaction's update loops and the post-apply reference check all read this
 * list. A table added or removed here changes every one of those paths together,
 * so no reference can be renamed on one path and silently orphaned on another.
 *
 * `artwork_photo_variants.parentId` is a photo/document entry id, not an
 * Artwork id, so it deliberately stays out. Media namespace ids never move.
 */
export const RENAME_REFERENCES = {
  catalogue: [
    { table: "artworks", column: "collectionId" },
    { table: "collection_collaborators", column: "collectionId" },
    { table: "collection_invitations", column: "collectionId" },
    { table: "collection_access_grants", column: "collectionId" },
    { table: "collection_unlock_attempts", column: "collectionId" },
    { table: "selections", column: "collectionId" },
    { table: "pdf_imports", column: "collectionId" },
  ],
  artwork: [
    { table: "artwork_photos", column: "artworkId" },
    { table: "artwork_documents", column: "artworkId" },
    { table: "selection_works", column: "artworkId" },
  ],
} as const satisfies {
  catalogue: readonly RenameReference[];
  artwork: readonly RenameReference[];
};

type CatalogueReferenceTable =
  (typeof RENAME_REFERENCES.catalogue)[number]["table"];
type ArtworkReferenceTable =
  (typeof RENAME_REFERENCES.artwork)[number]["table"];

/** Where each catalogue-referring table's ids come from in the planner input. */
const catalogueReferenceIds: Record<
  CatalogueReferenceTable,
  (input: LegacyRenameInput) => string[]
> = {
  artworks: (input) => input.artworks.map((row) => row.catalogueId),
  collection_collaborators: (input) =>
    input.collaborators.map((row) => row.catalogueId),
  collection_invitations: (input) =>
    input.invitations.map((row) => row.catalogueId),
  collection_access_grants: (input) =>
    input.accessGrants.map((row) => row.catalogueId),
  collection_unlock_attempts: (input) =>
    input.unlockAttempts.map((row) => row.catalogueId),
  selections: (input) => input.selections.map((row) => row.catalogueId),
  pdf_imports: (input) => input.pdfImports.map((row) => row.catalogueId),
};

/** Where each artwork-referring table's ids come from in the planner input. */
const artworkReferenceIds: Record<
  ArtworkReferenceTable,
  (input: LegacyRenameInput) => string[]
> = {
  artwork_photos: (input) => input.photos.map((row) => row.artworkId),
  artwork_documents: (input) => input.documents.map((row) => row.artworkId),
  selection_works: (input) => input.selectionWorks.map((row) => row.artworkId),
};

const catalogueReferences = (
  input: LegacyRenameInput,
): { table: string; ids: string[] }[] =>
  RENAME_REFERENCES.catalogue.map(({ table }) => ({
    table,
    ids: catalogueReferenceIds[table](input),
  }));

const artworkReferences = (
  input: LegacyRenameInput,
): { table: string; ids: string[] }[] =>
  RENAME_REFERENCES.artwork.map(({ table }) => ({
    table,
    ids: artworkReferenceIds[table](input),
  }));

/** A refusal list that never repeats the same sentence. */
function refusalCollector(): {
  refuse: (message: string) => void;
  messages: string[];
} {
  const seen = new Set<string>();
  const messages: string[] = [];
  return {
    messages,
    refuse(message) {
      if (seen.has(message)) return;
      seen.add(message);
      messages.push(message);
    },
  };
}

function validateIds(
  table: string,
  entity: string,
  rows: { id: string }[],
  refuse: (message: string) => void,
): boolean {
  let valid = true;
  for (const { id } of rows) {
    if (isKnownId(id)) continue;
    valid = false;
    refuse(
      `${table}: ${entity} id "${id}" is neither a ${ID_LENGTH}-character ` +
        "minted id nor a 32-character lowercase hexadecimal id",
    );
  }
  return valid;
}

/**
 * Derive the complete rename plan, or the reasons no plan can be made.
 *
 * Pure: the only effects are the returned value. The order of refusals follows
 * the order the checks run — shapes, then collisions, then in-flight work — so
 * an operator sees the first blocker in the same place every run.
 */
export function planLegacyRename(input: LegacyRenameInput): LegacyRenameResult {
  const { refuse, messages } = refusalCollector();

  const shapesValid =
    validateIds("collections", "Catalogue", input.catalogues, refuse) &&
    validateIds("artworks", "Artwork", input.artworks, refuse);

  // An unknown shape cannot be mapped safely: the length may be wrong, the
  // case may be wrong, or a hyphen may have landed inside the id. Report every
  // bad row before stopping.
  if (!shapesValid) return { ok: false, refusals: messages };

  const cataloguePairs: LegacyRenamePair[] = [];
  for (const { id } of input.catalogues) {
    if (isLegacyId(id)) {
      cataloguePairs.push({ oldId: id, newId: shortIdFromLegacy(id) });
    }
  }

  const artworkPairs: LegacyRenamePair[] = [];
  for (const { id } of input.artworks) {
    if (isLegacyId(id)) {
      artworkPairs.push({ oldId: id, newId: shortIdFromLegacy(id) });
    }
  }

  const catalogueNewIds = new Map(
    cataloguePairs.map((pair) => [pair.oldId, pair.newId]),
  );
  const artworkNewIds = new Map(
    artworkPairs.map((pair) => [pair.oldId, pair.newId]),
  );

  // A derived id must not repeat within its entity, and must not already be a
  // primary key there. Two legacy ids can share their first ten characters;
  // that is a real collision, not a theoretical one.
  for (const entity of [
    {
      table: "collections",
      entity: "Catalogue",
      pairs: cataloguePairs,
      existing: input.catalogues.map((row) => row.id),
    },
    {
      table: "artworks",
      entity: "Artwork",
      pairs: artworkPairs,
      existing: input.artworks.map((row) => row.id),
    },
  ]) {
    const derived = new Map<string, string>();
    const existing = new Set(entity.existing);
    for (const { oldId, newId } of entity.pairs) {
      const previous = derived.get(newId);
      if (previous !== undefined) {
        refuse(
          `${entity.table}: ${entity.entity} ids "${previous}" and ` +
            `"${oldId}" both derive the new id "${newId}"`,
        );
      } else {
        derived.set(newId, oldId);
      }
      if (existing.has(newId)) {
        refuse(
          `${entity.table}: derived ${entity.entity.toLowerCase()} id ` +
            `"${newId}" already exists`,
        );
      }
    }
  }

  // There are no foreign keys on the domain tables, so a dangling child row
  // can already occupy a derived new id. Updating a parent into that value
  // would collide with a primary key or a unique index; refuse and name the
  // table that holds the occupant.
  for (const [table, ids] of catalogueReferences(input).map(
    (reference) => [reference.table, reference.ids] as const,
  )) {
    for (const { newId } of cataloguePairs) {
      if (ids.includes(newId)) {
        refuse(
          `${table}: derived catalogue id "${newId}" is already used by a ` +
            "referring row",
        );
      }
    }
  }

  for (const [table, ids] of artworkReferences(input).map(
    (reference) => [reference.table, reference.ids] as const,
  )) {
    for (const { newId } of artworkPairs) {
      if (ids.includes(newId)) {
        refuse(
          `${table}: derived artwork id "${newId}" is already used by a ` +
            "referring row",
        );
      }
    }
  }

  // A rename while a PDF import is still in flight would orphan its staging
  // prefix and its target Catalogue reference. The check is unqualified by
  // Catalogue: this is a one-off, and the safest refusal is the broadest.
  for (const job of input.pdfImports) {
    if (
      !TERMINAL_PDF_IMPORT_STATUSES.has(job.status) &&
      job.expiresAt.getTime() > input.now.getTime()
    ) {
      refuse(
        `pdf_imports: active PDF import for catalogue "${job.catalogueId}" ` +
          `(status "${job.status}")`,
      );
    }
  }

  // Staging keys embed the old Catalogue and Artwork ids. The rename does not
  // rewrite them, so any staged object would be left under a retired prefix.
  if (input.stagingKeys.length > 0) {
    refuse(
      `staging/ prefix: ${input.stagingKeys.length} staged object(s) exist; ` +
        "refusing while uploads are in flight",
    );
  }

  if (messages.length > 0) return { ok: false, refusals: messages };

  const mediaMoves: MediaMove[] = [];
  for (const key of input.mediaKeys) {
    const parsed = parseMediaKey(key);
    if (!parsed || parsed.kind !== "final") continue;

    const catalogueId =
      catalogueNewIds.get(parsed.catalogueId) ?? parsed.catalogueId;
    const artworkId = artworkNewIds.get(parsed.artworkId) ?? parsed.artworkId;
    if (catalogueId === parsed.catalogueId && artworkId === parsed.artworkId) {
      continue;
    }

    const build =
      parsed.population === "photos" ? finalPhotoKey : finalDocumentKey;
    mediaMoves.push({
      fromKey: key,
      toKey: build(
        parsed.namespaceId,
        catalogueId,
        artworkId,
        parsed.entryId,
        parsed.key,
        parsed.ext,
      ),
    });
  }

  const counts: LegacyRenameCounts = {
    catalogues: cataloguePairs.length,
    artworks: artworkPairs.length,
    artworkCatalogueRefs: input.artworks.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    collaborators: input.collaborators.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    invitations: input.invitations.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    accessGrants: input.accessGrants.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    unlockAttempts: input.unlockAttempts.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    selections: input.selections.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    pdfImports: input.pdfImports.filter((row) =>
      catalogueNewIds.has(row.catalogueId),
    ).length,
    photos: input.photos.filter((row) => artworkNewIds.has(row.artworkId))
      .length,
    documents: input.documents.filter((row) => artworkNewIds.has(row.artworkId))
      .length,
    selectionWorks: input.selectionWorks.filter((row) =>
      artworkNewIds.has(row.artworkId),
    ).length,
    mediaObjects: mediaMoves.length,
  };

  return {
    ok: true,
    plan: {
      catalogues: cataloguePairs,
      artworks: artworkPairs,
      mediaMoves,
      counts,
    },
  };
}

/** One retained old object and the new key that replaced it. */
export type CleanupDeletion = { oldKey: string; newKey: string };

/** A final key that was examined but deliberately left alone. */
export type CleanupSkip = { key: string; reason: string };

/** Everything the pure cleanup planner reads. The CLI supplies it, tests fake it. */
export type CleanupInput = {
  /** Every Catalogue primary key, after the rename. */
  catalogueIds: string[];
  /** Every Artwork row, with the Catalogue it belongs to. */
  artworks: ArtworkRow[];
  /** Every final `artworks/...` key, old and new. */
  finalKeys: string[];
  /** Every `staging/` key, whose presence refuses the cleanup. */
  stagingKeys: string[];
  pdfImports: PdfImportRow[];
  now: Date;
  /** When the database snapshot that makes the old media recoverable was taken. */
  backupTakenAt: Date;
  retentionDays: number;
};

export type CleanupResult = {
  /** Whether every gate passed; `false` means nothing may be deleted. */
  ok: boolean;
  deletions: CleanupDeletion[];
  refusals: string[];
  skipped: CleanupSkip[];
};

/**
 * Plan the removal of the old-key media objects left behind by the rename.
 *
 * Pure: the only effect is the returned value. The gates run in the order an
 * operator reads them — retention, then an unmigrated row, then in-flight work
 * — and any refusal returns before a single key is considered deletable, so a
 * half-finished apply can never delete the objects its old rows still name.
 *
 * A key is deletable only when its legacy-shaped segment(s) derive short ids
 * that name an existing Catalogue and Artwork, the Artwork belongs to that
 * Catalogue, and the new key already exists. An object that fails any of those
 * checks is reported as skipped, never deleted: removing it would be
 * irreversible and there is no alias table to recover the mapping from.
 */
export function planCleanup(input: CleanupInput): CleanupResult {
  const refusals: string[] = [];

  // The CLI parser owns `--confirm-retention`: a confirmation that can never be
  // false is not a gate, so the planner only validates the retention facts.
  if (!Number.isInteger(input.retentionDays) || input.retentionDays <= 0) {
    refusals.push(
      `retention days must be a positive integer, got ${input.retentionDays}`,
    );
  }

  const backupTime = input.backupTakenAt.getTime();
  const nowTime = input.now.getTime();
  if (!Number.isFinite(backupTime)) {
    refusals.push("backup taken-at is not a valid timestamp");
  } else if (backupTime > nowTime) {
    refusals.push("backup taken-at is in the future");
  } else if (
    Number.isInteger(input.retentionDays) &&
    input.retentionDays > 0 &&
    nowTime < backupTime + input.retentionDays * DAY_MS
  ) {
    refusals.push(
      `retention window has not elapsed: the backup is ` +
        `${input.retentionDays} day(s) old at the earliest, and it was taken ` +
        `${Math.floor((nowTime - backupTime) / DAY_MS)} day(s) ago`,
    );
  }

  // A still-legacy primary key means the apply did not finish, so the old
  // object is still the one its row names. Refuse the whole run rather than
  // delete an object a live row depends on.
  for (const id of input.catalogueIds) {
    if (isLegacyId(id)) {
      refusals.push(
        `collections: legacy Catalogue id "${id}" is still present; the ` +
          "rename did not complete",
      );
    }
  }
  for (const { id } of input.artworks) {
    if (isLegacyId(id)) {
      refusals.push(
        `artworks: legacy Artwork id "${id}" is still present; the rename ` +
          "did not complete",
      );
    }
  }

  for (const job of input.pdfImports) {
    if (
      !TERMINAL_PDF_IMPORT_STATUSES.has(job.status) &&
      job.expiresAt.getTime() > nowTime
    ) {
      refusals.push(
        `pdf_imports: active PDF import for catalogue "${job.catalogueId}" ` +
          `(status "${job.status}"); refusing while work is in flight`,
      );
    }
  }

  if (input.stagingKeys.length > 0) {
    refusals.push(
      `staging/ prefix: ${input.stagingKeys.length} staged object(s) exist; ` +
        "refusing while uploads are in flight",
    );
  }

  if (refusals.length > 0) {
    return { ok: false, deletions: [], refusals, skipped: [] };
  }

  const catalogueIds = new Set(input.catalogueIds);
  const artworks = new Map(input.artworks.map((row) => [row.id, row]));
  const finalKeys = new Set(input.finalKeys);
  const deletions: CleanupDeletion[] = [];
  const skipped: CleanupSkip[] = [];

  for (const key of input.finalKeys) {
    const parsed = parseMediaKey(key);
    if (!parsed || parsed.kind !== "final") {
      skipped.push({ key, reason: "not a final media key" });
      continue;
    }

    const resolvedCatalogueId = isLegacyId(parsed.catalogueId)
      ? shortIdFromLegacy(parsed.catalogueId)
      : parsed.catalogueId;
    const resolvedArtworkId = isLegacyId(parsed.artworkId)
      ? shortIdFromLegacy(parsed.artworkId)
      : parsed.artworkId;

    if (
      resolvedCatalogueId === parsed.catalogueId &&
      resolvedArtworkId === parsed.artworkId
    ) {
      skipped.push({ key, reason: "key already uses the current ids" });
      continue;
    }

    if (!catalogueIds.has(resolvedCatalogueId)) {
      skipped.push({
        key,
        reason: `no Catalogue "${resolvedCatalogueId}" exists`,
      });
      continue;
    }

    const artwork = artworks.get(resolvedArtworkId);
    if (!artwork) {
      skipped.push({
        key,
        reason: `no Artwork "${resolvedArtworkId}" exists`,
      });
      continue;
    }

    if (artwork.catalogueId !== resolvedCatalogueId) {
      skipped.push({
        key,
        reason:
          `Artwork "${resolvedArtworkId}" belongs to Catalogue ` +
          `"${artwork.catalogueId}", not "${resolvedCatalogueId}"`,
      });
      continue;
    }

    const build =
      parsed.population === "photos" ? finalPhotoKey : finalDocumentKey;
    const newKey = build(
      parsed.namespaceId,
      resolvedCatalogueId,
      resolvedArtworkId,
      parsed.entryId,
      parsed.key,
      parsed.ext,
    );

    if (!finalKeys.has(newKey)) {
      skipped.push({ key, reason: `new key "${newKey}" does not exist` });
      continue;
    }

    deletions.push({ oldKey: key, newKey });
  }

  return { ok: true, deletions, refusals: [], skipped };
}

/** The head facts a copy check compares: size, content type and metadata. */
export type ObjectHeadFacts = {
  contentLength: number | null;
  contentType: string | null;
  metadata: Record<string, string>;
};

/**
 * A metadata map with lowercase keys in a stable order.
 *
 * S3 metadata names are case-insensitive, so the comparison must not turn a
 * case difference into a failed copy; sorting also makes a mismatch message
 * name the same key on every run.
 */
function normaliseMetadata(
  metadata: Record<string, string> | undefined,
): Record<string, string> {
  const lowercase: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    lowercase[key.toLowerCase()] = value;
  }
  return Object.fromEntries(
    Object.entries(lowercase).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );
}

/** The facts an object head answers, narrowed to what the copy check needs. */
export function headFacts(head: {
  ContentLength?: number;
  ContentType?: string;
  Metadata?: Record<string, string>;
}): ObjectHeadFacts {
  return {
    contentLength: head.ContentLength ?? null,
    contentType: head.ContentType ?? null,
    metadata: normaliseMetadata(head.Metadata),
  };
}

/**
 * Decide whether a copied object matches its source.
 *
 * Size, content type and custom metadata are the facts the operator can verify
 * without fetching the bytes; a mismatch means the copy did not carry the
 * source's record and the rename must abort before any database write.
 */
export function copyVerificationRefusal(
  source: ObjectHeadFacts,
  destination: ObjectHeadFacts,
): string | null {
  if (destination.contentLength !== source.contentLength) {
    return (
      `copied size ${destination.contentLength ?? "missing"} does not match ` +
      `source size ${source.contentLength ?? "missing"}`
    );
  }
  if (destination.contentType !== source.contentType) {
    return (
      `copied content type "${destination.contentType}" does not match ` +
      `source content type "${source.contentType}"`
    );
  }

  const keys = new Set([
    ...Object.keys(source.metadata),
    ...Object.keys(destination.metadata),
  ]);
  for (const key of [...keys].sort()) {
    if (source.metadata[key] !== destination.metadata[key]) {
      return (
        `copied metadata "${key}" is ` +
        `"${destination.metadata[key] ?? "missing"}", source is ` +
        `"${source.metadata[key] ?? "missing"}"`
      );
    }
  }
  return null;
}

/**
 * Refuse an apply unless every planned move has a verified copy and the counts
 * agree.
 *
 * This is the last gate before the transaction: the copy loop records a source
 * fact per destination, and the plan may have regrouped since. Equal counts and
 * a verified fact for every planned move are what make the database swap safe.
 */
export function copyCountRefusal(
  planned: readonly { toKey: string }[],
  verifiedToKeys: Iterable<string>,
): string | null {
  const verified = new Set(verifiedToKeys);
  const unverified = planned.filter((move) => !verified.has(move.toKey));
  if (unverified.length > 0) {
    return (
      `${unverified.length} planned media move(s) have no verified copy: ` +
      unverified.map((move) => move.toKey).join(", ")
    );
  }
  if (verified.size !== planned.length) {
    return (
      `verified ${verified.size} copied object(s) but planned ` +
      `${planned.length}`
    );
  }
  return null;
}

/**
 * Refuse an apply without a fresh database backup behind it.
 *
 * The path is a plain fact the operator supplies; this checks it exists, is a
 * non-empty file and was taken within the last day, because an empty or stale
 * file is not the snapshot the rollback depends on.
 */
export function backupRefusal(path: string): string | null {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return `backup path "${path}" does not exist`;
  }
  if (!stat.isFile()) return `backup path "${path}" is not a file`;
  if (stat.size === 0) return `backup path "${path}" is empty`;
  if (Date.now() - stat.mtimeMs > BACKUP_MAX_AGE_MS) {
    return `backup path "${path}" is older than 24 hours`;
  }
  return null;
}

/**
 * The refusal an active PDF import earns under the transaction lock, or null
 * when none exists. Split out so the destructive path's last in-flight gate has
 * a unit seam even though the transaction itself stays manual.
 */
export function activeImportRefusal(
  job: { collectionId: string; status: string } | undefined,
): string | null {
  if (!job) return null;
  return (
    `pdf_imports: active PDF import for catalogue "${job.collectionId}" ` +
    `(status "${job.status}") appeared while the rename transaction was ` +
    "starting; nothing was renamed"
  );
}

/** One fact a post-apply check can refuse on. */
export type PostApplyFacts = {
  /** Parent ids that still match the legacy 32-lowercase-hex shape. */
  remainingLegacyIds: { table: string; id: string }[];
  /** Renamed ids that the post-apply read could not find. */
  missingNewIds: { table: string; id: string }[];
  /** Old ids that are still primary keys after the swap. */
  remainingOldIds: { table: string; id: string }[];
  /** Reference rows whose parent no longer exists. */
  staleReferences: { table: string; column: string; id: string }[];
  /** Copied media keys that are not present. */
  missingMediaKeys: string[];
  /** Copied media keys whose size differs from the source's. */
  mismatchedMedia: {
    key: string;
    expectedSize: number | null;
    actualSize: number | null;
  }[];
  /** Old media keys that did not survive the apply. */
  missingRetainedMediaKeys: string[];
};

/**
 * Turn post-apply facts into the operator's failure list.
 *
 * Pure: the caller gathers the facts from the database and storage, and this
 * decides what makes the run unsuccessful. Every problem is reported, so one
 * re-run shows the whole state rather than the first symptom.
 */
export function postApplyRefusals(facts: PostApplyFacts): string[] {
  const refusals: string[] = [];

  for (const { table, id } of facts.remainingLegacyIds) {
    refusals.push(`${table}: legacy id "${id}" is still present`);
  }
  for (const { table, id } of facts.missingNewIds) {
    refusals.push(`${table}: renamed id "${id}" is missing`);
  }
  for (const { table, id } of facts.remainingOldIds) {
    refusals.push(`${table}: old id "${id}" is still present`);
  }
  for (const { table, column, id } of facts.staleReferences) {
    refusals.push(
      `${table}.${column}: "${id}" does not name an existing parent`,
    );
  }
  for (const key of facts.missingMediaKeys) {
    refusals.push(`media: copied object "${key}" is missing`);
  }
  for (const { key, expectedSize, actualSize } of facts.mismatchedMedia) {
    refusals.push(
      `media: copied object "${key}" is ${actualSize} bytes, expected ` +
        `${expectedSize}`,
    );
  }
  for (const key of facts.missingRetainedMediaKeys) {
    refusals.push(`media: retained old object "${key}" is missing`);
  }

  return refusals;
}

/** Every table the rename's transaction locks, primary keys included. */
function lockedTables(): string[] {
  const tables = new Set<string>(["collections", "artworks"]);
  for (const { table } of [
    ...RENAME_REFERENCES.catalogue,
    ...RENAME_REFERENCES.artwork,
  ]) {
    tables.add(table);
  }
  return [...tables];
}

/** The ids one referring column currently holds, read through raw SQL. */
async function readReferenceIds(
  db: Database,
  sql: Sql,
  table: string,
  column: string,
): Promise<{ table: string; column: string; ids: string[] }> {
  const rows = (await db.execute(
    sql`select ${sql.identifier(column)} from ${sql.identifier(table)}`,
  )) as unknown as Record<string, unknown>[];
  return { table, column, ids: rows.map((row) => String(row[column])) };
}

/** Whether two plans map the same old ids to the same new ids. */
function samePairSet(
  left: LegacyRenamePair[],
  right: LegacyRenamePair[],
): boolean {
  const leftMap = new Map(left.map((pair) => [pair.oldId, pair.newId]));
  const rightMap = new Map(right.map((pair) => [pair.oldId, pair.newId]));
  if (leftMap.size !== rightMap.size) return false;
  for (const [oldId, newId] of leftMap) {
    if (rightMap.get(oldId) !== newId) return false;
  }
  return true;
}

/** The exit-1 report for an apply that refused or aborted. */
class ApplyRefusal extends Error {
  constructor(readonly refusals: string[]) {
    super(refusals.join("\n"));
    this.name = "ApplyRefusal";
  }
}

type Database = (typeof import("../apps/api/src/db"))["db"];
type Sql = (typeof import("../apps/api/src/db"))["sql"];
type TableModule = typeof import("@arcula/db");
type StorageModule = typeof import("../apps/api/src/storage");

type ApplyDeps = {
  db: Database;
  sql: Sql;
  tables: TableModule;
  storage: StorageModule;
  gatherInput: () => Promise<LegacyRenameInput>;
};

/**
 * Copy every final media object to its new key, verify the copies, and only
 * then rename the parent ids and every reference in one short transaction.
 *
 * Every refusal leaves the old rows, old references and old objects untouched.
 * New copies may remain when a later step aborts; that is harmless because the
 * old keys are what the unmigrated rows still name, and cleanup removes the
 * retained objects after the backup window.
 */
async function runApply(deps: ApplyDeps): Promise<void> {
  const initial = planLegacyRename(await deps.gatherInput());
  if (!initial.ok) throw new ApplyRefusal(initial.refusals);

  let plan = initial.plan;
  const copiedFacts = new Map<string, ObjectHeadFacts>();
  let copiedCount = 0;

  const tryHead = async (key: string) => {
    try {
      return await deps.storage.headObject(key);
    } catch (error) {
      if (deps.storage.isObjectMissing(error)) return null;
      throw error;
    }
  };

  // Copy and verify, then re-read the whole input and plan again. A new active
  // import or staged upload can appear while the copies run; the second plan
  // sees it and refuses. Two consecutive plans that agree on the id maps and
  // add no move mean the copy set is complete; a third round without that
  // agreement aborts rather than chasing a moving target.
  for (let round = 1; ; round++) {
    const pending = plan.mediaMoves.filter(
      (move) => !copiedFacts.has(move.toKey),
    );

    for (const move of pending) {
      const source = await tryHead(move.fromKey);
      if (!source) {
        throw new ApplyRefusal([
          `media: source object "${move.fromKey}" is missing; nothing was renamed`,
        ]);
      }
      const sourceFacts = headFacts(source);

      await deps.storage.copyObjectPreservingMetadata(move.fromKey, move.toKey);

      const destination = await tryHead(move.toKey);
      if (!destination) {
        throw new ApplyRefusal([
          `media: copied object "${move.toKey}" is missing; nothing was renamed`,
        ]);
      }
      const verification = copyVerificationRefusal(
        sourceFacts,
        headFacts(destination),
      );
      if (verification) {
        throw new ApplyRefusal([
          `media: ${move.toKey}: ${verification}; nothing was renamed`,
        ]);
      }

      copiedFacts.set(move.toKey, sourceFacts);
      copiedCount += 1;
    }

    if (pending.length > 0) {
      console.log(
        `Copied and verified ${pending.length} media object(s) ` +
          `(${copiedCount} total).`,
      );
    }

    const regrouped = planLegacyRename(await deps.gatherInput());
    if (!regrouped.ok) throw new ApplyRefusal(regrouped.refusals);
    if (
      !samePairSet(plan.catalogues, regrouped.plan.catalogues) ||
      !samePairSet(plan.artworks, regrouped.plan.artworks)
    ) {
      throw new ApplyRefusal([
        "the old-to-new id maps changed while media was copied; nothing was renamed",
      ]);
    }

    plan = regrouped.plan;
    const stillPending = plan.mediaMoves.filter(
      (move) => !copiedFacts.has(move.toKey),
    );
    if (stillPending.length === 0) break;
    if (round >= 3) {
      throw new ApplyRefusal([
        `media: ${stillPending.length} new move(s) kept appearing after ` +
          `${round} rounds; nothing was renamed`,
      ]);
    }
  }

  // The copy loop records one source fact per destination, but the plan can
  // regroup while it runs. Before the swap, every planned move must have a
  // verified copy and the verified count must equal the planned count.
  const copyCount = copyCountRefusal(plan.mediaMoves, copiedFacts.keys());
  if (copyCount) {
    throw new ApplyRefusal([`media: ${copyCount}; nothing was renamed`]);
  }

  await deps.db.transaction(async (tx) => {
    // EXCLUSIVE conflicts with the ROW EXCLUSIVE every write takes and still
    // admits ACCESS SHARE, so readers continue while the swap runs.
    const tables = lockedTables().map((table) => deps.sql.identifier(table));
    await tx.execute(deps.sql`
      LOCK TABLE ${deps.sql.join(tables, deps.sql`, `)} IN EXCLUSIVE MODE;
    `);

    // The staging pre-check ran immediately before this transaction, but an
    // import can start in the window since. Re-ask under the lock, before any
    // update, so an in-flight job cannot be orphaned by the swap. This is the
    // one check the S3 staging listing cannot make under the DB lock.
    const terminalStatuses = deps.sql.join(
      [...TERMINAL_PDF_IMPORT_STATUSES].map((status) => deps.sql`${status}`),
      deps.sql`, `,
    );
    const activeImports = (await tx.execute(deps.sql`
      select "collectionId", "status"
      from "pdf_imports"
      where "status" not in (${terminalStatuses})
        and "expiresAt" > ${new Date().toISOString()}
      limit 1
    `)) as unknown as { collectionId: string; status: string }[];
    const inFlight = activeImportRefusal(activeImports[0]);
    if (inFlight) throw new ApplyRefusal([inFlight]);

    for (const { oldId, newId } of plan.catalogues) {
      for (const { table, column } of RENAME_REFERENCES.catalogue) {
        await tx.execute(deps.sql`
          update ${deps.sql.identifier(table)}
          set ${deps.sql.identifier(column)} = ${newId}
          where ${deps.sql.identifier(column)} = ${oldId}
        `);
      }
      await tx.execute(deps.sql`
        update "collections" set "id" = ${newId} where "id" = ${oldId}
      `);
    }

    for (const { oldId, newId } of plan.artworks) {
      for (const { table, column } of RENAME_REFERENCES.artwork) {
        await tx.execute(deps.sql`
          update ${deps.sql.identifier(table)}
          set ${deps.sql.identifier(column)} = ${newId}
          where ${deps.sql.identifier(column)} = ${oldId}
        `);
      }
      await tx.execute(deps.sql`
        update "artworks" set "id" = ${newId} where "id" = ${oldId}
      `);
    }
  });

  console.log(
    `Renamed ${plan.catalogues.length} catalogue(s) and ` +
      `${plan.artworks.length} artwork(s) in one transaction.`,
  );

  const [
    catalogueRows,
    artworkRows,
    catalogueReferenceRows,
    artworkReferenceRows,
  ] = await Promise.all([
    deps.db
      .select({ id: deps.tables.catalogues.id })
      .from(deps.tables.catalogues),
    deps.db.select({ id: deps.tables.artworks.id }).from(deps.tables.artworks),
    Promise.all(
      RENAME_REFERENCES.catalogue.map(({ table, column }) =>
        readReferenceIds(deps.db, deps.sql, table, column),
      ),
    ),
    Promise.all(
      RENAME_REFERENCES.artwork.map(({ table, column }) =>
        readReferenceIds(deps.db, deps.sql, table, column),
      ),
    ),
  ]);

  const catalogueIds = new Set(catalogueRows.map((row) => row.id));
  const artworkIds = new Set(artworkRows.map((row) => row.id));

  const remainingLegacyIds: PostApplyFacts["remainingLegacyIds"] = [
    ...catalogueRows
      .filter((row) => isLegacyId(row.id))
      .map((row) => ({ table: "collections", id: row.id })),
    ...artworkRows
      .filter((row) => isLegacyId(row.id))
      .map((row) => ({ table: "artworks", id: row.id })),
  ];

  const missingNewIds: PostApplyFacts["missingNewIds"] = [
    ...plan.catalogues
      .filter((pair) => !catalogueIds.has(pair.newId))
      .map((pair) => ({ table: "collections", id: pair.newId })),
    ...plan.artworks
      .filter((pair) => !artworkIds.has(pair.newId))
      .map((pair) => ({ table: "artworks", id: pair.newId })),
  ];

  const remainingOldIds: PostApplyFacts["remainingOldIds"] = [
    ...plan.catalogues
      .filter((pair) => catalogueIds.has(pair.oldId))
      .map((pair) => ({ table: "collections", id: pair.oldId })),
    ...plan.artworks
      .filter((pair) => artworkIds.has(pair.oldId))
      .map((pair) => ({ table: "artworks", id: pair.oldId })),
  ];

  // The post-apply check reads the same reference list the update loops used,
  // so a forgotten column cannot pass the swap and then go unchecked.
  const staleReferences: PostApplyFacts["staleReferences"] = [];
  for (const { table, column, ids } of [
    ...catalogueReferenceRows,
    ...artworkReferenceRows,
  ]) {
    const parents = column === "collectionId" ? catalogueIds : artworkIds;
    for (const id of ids) {
      if (!parents.has(id)) staleReferences.push({ table, column, id });
    }
  }

  const missingMediaKeys: string[] = [];
  const mismatchedMedia: PostApplyFacts["mismatchedMedia"] = [];
  const missingRetainedMediaKeys: string[] = [];

  for (const move of plan.mediaMoves) {
    const expected = copiedFacts.get(move.toKey);
    const destination = await tryHead(move.toKey);
    if (!destination) {
      missingMediaKeys.push(move.toKey);
    } else if (
      expected &&
      (destination.ContentLength ?? null) !== expected.contentLength
    ) {
      mismatchedMedia.push({
        key: move.toKey,
        expectedSize: expected.contentLength,
        actualSize: destination.ContentLength ?? null,
      });
    }

    if (!(await tryHead(move.fromKey))) {
      missingRetainedMediaKeys.push(move.fromKey);
    }
  }

  const refusals = postApplyRefusals({
    remainingLegacyIds,
    missingNewIds,
    remainingOldIds,
    staleReferences,
    missingMediaKeys,
    mismatchedMedia,
    missingRetainedMediaKeys,
  });
  if (refusals.length > 0) throw new ApplyRefusal(refusals);

  console.log(
    `Post-apply checks passed: no legacy ids remain, every renamed id exists, ` +
      `every reference resolves, ${copiedFacts.size} copied media object(s) ` +
      `match their sources, and every old media object is retained.`,
  );
}

type CleanupDeps = {
  storage: StorageModule;
  gatherInput: () => Promise<LegacyRenameInput>;
};

type CleanupArgs = {
  backupTakenAt: Date;
  retentionDays: number;
};

/**
 * Delete the retained old-key objects, then check the old keys are gone and
 * the new ones remain.
 *
 * This writes no database row and never runs as part of apply. Deleting an old
 * key is irreversible, so the planner's `ok` is the only gate that admits a
 * deletion, and a post-delete check reports anything that did not take.
 */
async function runCleanup(deps: CleanupDeps, args: CleanupArgs): Promise<void> {
  const input = await deps.gatherInput();

  const plan = planCleanup({
    catalogueIds: input.catalogues.map((row) => row.id),
    artworks: input.artworks,
    finalKeys: input.mediaKeys,
    stagingKeys: input.stagingKeys,
    pdfImports: input.pdfImports,
    now: input.now,
    backupTakenAt: args.backupTakenAt,
    retentionDays: args.retentionDays,
  });

  if (!plan.ok) throw new ApplyRefusal(plan.refusals);

  console.log(
    `Cleanup: ${plan.deletions.length} old-key object(s) to delete; ` +
      `${plan.skipped.length} key(s) kept.\n`,
  );
  for (const { oldKey, newKey } of plan.deletions) {
    console.log(`  ${oldKey}\n    -> ${newKey} (kept)`);
  }

  for (const { oldKey } of plan.deletions) {
    await deps.storage.deleteObject(oldKey);
  }

  const failures: string[] = [];
  for (const { oldKey, newKey } of plan.deletions) {
    let oldStillExists = true;
    try {
      await deps.storage.headObject(oldKey);
    } catch (error) {
      if (deps.storage.isObjectMissing(error)) oldStillExists = false;
      else throw error;
    }
    if (oldStillExists) failures.push(`old object "${oldKey}" still exists`);

    let newStillExists = true;
    try {
      await deps.storage.headObject(newKey);
    } catch (error) {
      if (deps.storage.isObjectMissing(error)) newStillExists = false;
      else throw error;
    }
    if (!newStillExists) failures.push(`new object "${newKey}" is missing`);
  }

  if (failures.length > 0) throw new ApplyRefusal(failures);

  console.log(
    `Deleted ${plan.deletions.length} old-key object(s); ` +
      `${plan.skipped.length} key(s) were not old keys. ` +
      "The old keys are gone and the new keys remain.",
  );
}

const USAGE = `Usage: bun scripts/legacy-id-migration.ts --dry-run
       bun scripts/legacy-id-migration.ts --apply --backup <path>
       bun scripts/legacy-id-migration.ts --cleanup \\
         --backup-taken-at <ISO timestamp> --retention-days <positive integer> \\
         --confirm-retention

Modes:
  --dry-run             derive the first ten characters of every legacy id and
                        print every old-to-new pair plus the affected row and
                        object counts; changes nothing
  --apply --backup <p>  copy every final media object to its new key and verify
                        the copies, then rename the ids and every referring row
                        in one short transaction; the backup path must name an
                        existing, non-empty file taken within the last 24 hours
  --cleanup ...         after the snapshot's retention window, delete only the
                        old-key objects whose short rows and new keys exist; it
                        changes no database row and is never part of apply
`;

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

type RunMode =
  | { kind: "dry-run" }
  | { kind: "apply"; backup: string }
  | {
      kind: "cleanup";
      backupTakenAt: Date;
      retentionDays: number;
    };

/**
 * Parse the cleanup shape: four parts, each exactly once, in any order.
 *
 * The confirmation flag is a presence, never a value, and it is the parser's
 * gate: a cleanup without `--confirm-retention` is not a run mode at all, so it
 * exits with the usage text before any service is imported. Every other token
 * is a flag or the value beside it, so a missing, repeated or unknown argument
 * falls through to the usage text rather than starting a destructive run.
 */
export function parseCleanup(
  args: string[],
): Extract<RunMode, { kind: "cleanup" }> | null {
  const flags = [
    "--cleanup",
    "--backup-taken-at",
    "--retention-days",
    "--confirm-retention",
  ];
  if (args.length !== 6) return null;
  for (const flag of flags) {
    if (args.filter((arg) => arg === flag).length !== 1) return null;
  }

  const valueAfter = (flag: string): string | undefined => {
    const value = args[args.indexOf(flag) + 1];
    return value !== undefined && !value.startsWith("--") ? value : undefined;
  };

  const backupRaw = valueAfter("--backup-taken-at");
  const daysRaw = valueAfter("--retention-days");
  if (backupRaw === undefined || daysRaw === undefined) return null;
  if (!/^\d+$/.test(daysRaw)) return null;

  const backupTakenAt = new Date(backupRaw);
  const retentionDays = Number(daysRaw);
  if (Number.isNaN(backupTakenAt.getTime())) return null;
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) return null;

  return { kind: "cleanup", backupTakenAt, retentionDays };
}

/** Parse the whole command line into a run mode, or null for the usage text. */
export function parseArgs(args: string[]): RunMode | null {
  if (args.length === 1 && args[0] === "--dry-run") {
    return { kind: "dry-run" };
  }
  if (args.length === 3 && args[0] === "--apply" && args[1] === "--backup") {
    const backup = args[2];
    if (backup.length > 0) return { kind: "apply", backup };
  }
  if (args.includes("--cleanup")) return parseCleanup(args);
  return null;
}

function printPlan(plan: LegacyRenamePlan): void {
  console.log(`Catalogues (${plan.catalogues.length}):`);
  for (const { oldId, newId } of plan.catalogues) {
    console.log(`  ${oldId} -> ${newId}`);
  }

  console.log(`\nArtworks (${plan.artworks.length}):`);
  for (const { oldId, newId } of plan.artworks) {
    console.log(`  ${oldId} -> ${newId}`);
  }

  console.log(`\nMedia objects (${plan.mediaMoves.length}):`);
  for (const { fromKey, toKey } of plan.mediaMoves) {
    console.log(`  ${fromKey}\n    -> ${toKey}`);
  }

  console.log("\nAffected rows:");
  for (const [name, count] of Object.entries(plan.counts)) {
    console.log(`  ${name}: ${count}`);
  }
}

async function main(): Promise<void> {
  const mode = parseArgs(process.argv.slice(2));
  if (!mode) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  // The backup gate runs before any service import: an apply without a
  // recoverable snapshot must not even reach the database or object store.
  if (mode.kind === "apply") {
    const backup = backupRefusal(mode.backup);
    if (backup) {
      console.error(`refusing: ${backup}`);
      process.exitCode = 1;
      return;
    }
  }

  let closeDb: (() => Promise<unknown>) | undefined;

  try {
    // These modules read DATABASE_URL and S3_ENDPOINT at import time, so they
    // stay out of the module's top level: the pure planner must stay importable
    // by the scripts suite with no services running.
    const dbModule = await import("../apps/api/src/db");
    closeDb = dbModule.closeDb;
    const { db } = dbModule;
    const tables = await import("@arcula/db");
    const storage = await import("../apps/api/src/storage");

    // Every mode reads the same facts. Apply re-runs this immediately before
    // its transaction, so a write that landed during the media copy is seen.
    const gatherInput = async (): Promise<LegacyRenameInput> => {
      const [
        catalogueRows,
        artworkRows,
        collaboratorRows,
        invitationRows,
        accessGrantRows,
        unlockAttemptRows,
        selectionRows,
        pdfImportRows,
        photoRows,
        documentRows,
        selectionWorkRows,
        mediaKeys,
        stagingKeys,
      ] = await Promise.all([
        db
          .select({
            id: tables.catalogues.id,
            mediaNamespaceId: tables.catalogues.mediaNamespaceId,
            userId: tables.catalogues.userId,
          })
          .from(tables.catalogues),
        db
          .select({
            id: tables.artworks.id,
            catalogueId: tables.artworks.catalogueId,
          })
          .from(tables.artworks),
        db
          .select({
            catalogueId: tables.catalogueCollaborators.catalogueId,
          })
          .from(tables.catalogueCollaborators),
        db
          .select({ catalogueId: tables.catalogueInvitations.catalogueId })
          .from(tables.catalogueInvitations),
        db
          .select({ catalogueId: tables.catalogueAccessGrants.catalogueId })
          .from(tables.catalogueAccessGrants),
        db
          .select({ catalogueId: tables.catalogueUnlockAttempts.catalogueId })
          .from(tables.catalogueUnlockAttempts),
        db
          .select({ catalogueId: tables.selections.catalogueId })
          .from(tables.selections),
        db
          .select({
            catalogueId: tables.pdfImports.catalogueId,
            status: tables.pdfImports.status,
            expiresAt: tables.pdfImports.expiresAt,
          })
          .from(tables.pdfImports),
        db
          .select({ artworkId: tables.artworkPhotos.artworkId })
          .from(tables.artworkPhotos),
        db
          .select({ artworkId: tables.artworkDocuments.artworkId })
          .from(tables.artworkDocuments),
        db
          .select({ artworkId: tables.selectionWorks.artworkId })
          .from(tables.selectionWorks),
        storage.listObjects("artworks/"),
        storage.listObjects("staging/"),
      ]);

      return {
        catalogues: catalogueRows,
        artworks: artworkRows,
        collaborators: collaboratorRows,
        invitations: invitationRows,
        accessGrants: accessGrantRows,
        unlockAttempts: unlockAttemptRows,
        selections: selectionRows,
        pdfImports: pdfImportRows,
        photos: photoRows,
        documents: documentRows,
        selectionWorks: selectionWorkRows,
        mediaKeys,
        stagingKeys,
        now: new Date(),
      };
    };

    if (mode.kind === "apply") {
      await runApply({
        db,
        sql: dbModule.sql,
        tables,
        storage,
        gatherInput,
      });
      return;
    }

    if (mode.kind === "cleanup") {
      await runCleanup({ storage, gatherInput }, mode);
      return;
    }

    const result = planLegacyRename(await gatherInput());

    if (!result.ok) {
      for (const refusal of result.refusals) {
        console.error(`refusing: ${refusal}`);
      }
      process.exitCode = 1;
      return;
    }

    console.log("Dry run: no database row or storage object will change.\n");
    printPlan(result.plan);
  } catch (error) {
    if (error instanceof ApplyRefusal) {
      for (const refusal of error.refusals) {
        console.error(`refusing: ${refusal}`);
      }
    } else {
      console.error(`legacy id migration: ${describe(error)}`);
    }
    process.exitCode = 1;
  } finally {
    await closeDb?.();
  }
}

if (import.meta.main) {
  await main();
}
