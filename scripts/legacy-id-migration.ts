/**
 * Plan the one-off production rename of legacy Catalogue and Artwork ids.
 *
 * Legacy ids are the 32-lowercase-hex primary keys minted before the short-id
 * mint existed. The rename derives each new id from the old one — its first
 * ten characters — so no old-to-new mapping table is stored. This module owns
 * the dry run only: `planLegacyRename` is pure and makes no database or storage
 * call, and `main` reads the rows, prints the plan, and writes nothing.
 *
 * The planner is deliberately separate from the CLI. `bun run test:scripts`
 * imports it without services or environment, so anything that reads
 * `DATABASE_URL` or `S3_ENDPOINT` — `apps/api/src/db.ts` and
 * `apps/api/src/storage.ts` — is imported dynamically inside `main`.
 *
 * Run:
 *
 *   bun scripts/legacy-id-migration.ts --dry-run
 *
 * `--apply` and `--cleanup` are later tickets; this file reserves their names
 * in the usage text but does not implement them.
 */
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

const catalogueReferences = (
  input: LegacyRenameInput,
): { table: string; ids: string[] }[] => [
  { table: "artworks", ids: input.artworks.map((row) => row.catalogueId) },
  {
    table: "collection_collaborators",
    ids: input.collaborators.map((row) => row.catalogueId),
  },
  {
    table: "collection_invitations",
    ids: input.invitations.map((row) => row.catalogueId),
  },
  {
    table: "collection_access_grants",
    ids: input.accessGrants.map((row) => row.catalogueId),
  },
  {
    table: "collection_unlock_attempts",
    ids: input.unlockAttempts.map((row) => row.catalogueId),
  },
  { table: "selections", ids: input.selections.map((row) => row.catalogueId) },
  { table: "pdf_imports", ids: input.pdfImports.map((row) => row.catalogueId) },
];

const artworkReferences = (
  input: LegacyRenameInput,
): { table: string; ids: string[] }[] => [
  { table: "artwork_photos", ids: input.photos.map((row) => row.artworkId) },
  {
    table: "artwork_documents",
    ids: input.documents.map((row) => row.artworkId),
  },
  {
    table: "selection_works",
    ids: input.selectionWorks.map((row) => row.artworkId),
  },
];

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

const USAGE = `Usage: bun scripts/legacy-id-migration.ts --dry-run

Print the legacy Catalogue and Artwork id rename plan without changing any
database row or storage object.

Modes:
  --dry-run   derive the first ten characters of every legacy id and print every
              old-to-new pair plus the affected row and object counts
  --apply     (not implemented yet) copy media, then rename ids in one transaction
  --cleanup   (not implemented yet) remove the old objects after the backup lapses
`;

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== "--dry-run") {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  let closeDb: (() => Promise<unknown>) | undefined;

  try {
    // These modules read DATABASE_URL and S3_ENDPOINT at import time, so they
    // stay out of the module's top level: the pure planner must stay importable
    // by the scripts suite with no services running.
    const { db, closeDb: close } = await import("../apps/api/src/db");
    closeDb = close;
    const {
      catalogues,
      artworks,
      catalogueCollaborators,
      catalogueInvitations,
      catalogueAccessGrants,
      catalogueUnlockAttempts,
      selections,
      pdfImports,
      artworkPhotos,
      artworkDocuments,
      selectionWorks,
    } = await import("@arcula/db");
    const { listObjects } = await import("../apps/api/src/storage");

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
          id: catalogues.id,
          mediaNamespaceId: catalogues.mediaNamespaceId,
          userId: catalogues.userId,
        })
        .from(catalogues),
      db
        .select({ id: artworks.id, catalogueId: artworks.catalogueId })
        .from(artworks),
      db
        .select({ catalogueId: catalogueCollaborators.catalogueId })
        .from(catalogueCollaborators),
      db
        .select({ catalogueId: catalogueInvitations.catalogueId })
        .from(catalogueInvitations),
      db
        .select({ catalogueId: catalogueAccessGrants.catalogueId })
        .from(catalogueAccessGrants),
      db
        .select({ catalogueId: catalogueUnlockAttempts.catalogueId })
        .from(catalogueUnlockAttempts),
      db.select({ catalogueId: selections.catalogueId }).from(selections),
      db
        .select({
          catalogueId: pdfImports.catalogueId,
          status: pdfImports.status,
          expiresAt: pdfImports.expiresAt,
        })
        .from(pdfImports),
      db.select({ artworkId: artworkPhotos.artworkId }).from(artworkPhotos),
      db
        .select({ artworkId: artworkDocuments.artworkId })
        .from(artworkDocuments),
      db.select({ artworkId: selectionWorks.artworkId }).from(selectionWorks),
      listObjects("artworks/"),
      listObjects("staging/"),
    ]);

    const result = planLegacyRename({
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
    });

    if (!result.ok) {
      for (const refusal of result.refusals) {
        console.error(`refusing: ${refusal}`);
      }
      process.exitCode = 1;
      return;
    }

    const { plan } = result;
    console.log("Dry run: no database row or storage object will change.\n");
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
  } catch (error) {
    console.error(`legacy id migration: ${describe(error)}`);
    process.exitCode = 1;
  } finally {
    await closeDb?.();
  }
}

if (import.meta.main) {
  await main();
}
