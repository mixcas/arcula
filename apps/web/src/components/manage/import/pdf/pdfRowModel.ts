/**
 * The PDF import's review model: job rows → editable rows → a confirm payload.
 *
 * The API's result already holds the values and the warnings; this module only
 * adds live validation and the two conversions the page needs. It calls
 * `validateImportRow` directly (rather than widening the CSV row type) because
 * a PDF row carries facts CSV rows do not — `sourcePages` and the non-blocking
 * `possibleDuplicate` — and forcing it through `ImportRow` would drop them.
 */

import {
  MAX_ARTWORK_PHOTOS,
  mintId,
  pdfArtworkReviewValuesSchema,
  validateImportRow,
  type ImportRowIssue,
  type ImportRowValues,
  type PdfArtworkReviewValues,
  type PdfCandidate,
  type PdfConfirmRow,
  type PdfImportRow,
  type PdfScanRender,
} from "@arcula/shared";
import { scanPreviewUrl } from "./photos/photoPreview";

/** One review row: the job's row plus validation recomputed on every edit. */
export interface PdfReviewRow extends PdfImportRow {
  issues: ImportRowIssue[];
  /** The candidate entry ids in display order; index 0 is the primary. */
  photos: string[];
}

/** A row's photos, with an absent key read as none. */
export const photosOf = (row: { photos?: readonly string[] }): string[] =>
  row.photos === undefined ? [] : [...row.photos];

/**
 * The tray: every extracted candidate no row holds, in the linker's rank
 * order. Each candidate keeps its page, so the tray's page filter can work
 * without a second lookup.
 */
export const unassignedCandidates = (
  candidates: readonly PdfCandidate[],
  rows: readonly PdfImportRow[],
): PdfCandidate[] => {
  const assigned = new Set(rows.flatMap((row) => photosOf(row)));
  return candidates.filter((candidate) => !assigned.has(candidate.entryId));
};

export type PdfPhotoMoveStatus =
  "moved" | "reordered" | "removed" | "full" | "missing";

/**
 * One assignable photo in Review, whether it came from a page's painted image
 * or from a textless page's render.
 *
 * The row and the tray only need a name, a page and a preview URL; keeping the
 * two populations in one shape is what lets a scan move into a row through the
 * same move-only gate as a candidate. `scan` marks the render so the tray and
 * the photo list can say what it is; `fullPage`/`pages` are the candidate's own
 * facts.
 */
export interface PdfReviewPhoto {
  entryId: string;
  name: string;
  page: number;
  preview: string | null;
  fullPage?: boolean;
  pages?: number[];
  /** A textless page's render: assignable by hand, never auto-linked. */
  scan: boolean;
}

/**
 * Every photo the review can address, by entry id: the candidates in rank
 * order, then each scan by page. A scan's name is its page, because that is
 * the only fact the member can match it by; its preview is the staged key the
 * job read already carries.
 */
export const reviewPhotoCatalog = (
  candidates: readonly PdfCandidate[],
  scans: readonly PdfScanRender[],
  previewFor: (entryId: string) => string | null,
): Map<string, PdfReviewPhoto> => {
  const catalog = new Map<string, PdfReviewPhoto>();
  for (const candidate of candidates) {
    catalog.set(candidate.entryId, {
      entryId: candidate.entryId,
      name: candidate.name,
      page: candidate.page,
      preview: previewFor(candidate.entryId),
      fullPage: candidate.fullPage,
      ...(candidate.pages === undefined ? {} : { pages: candidate.pages }),
      scan: false,
    });
  }
  for (const scan of [...scans].sort((left, right) => left.page - right.page)) {
    catalog.set(scan.entryId, {
      entryId: scan.entryId,
      name: `Page ${scan.page} scan`,
      page: scan.page,
      preview: scanPreviewUrl(scan.key),
      scan: true,
    });
  }
  return catalog;
};

/** The tray: every catalog photo no row holds, in catalog order. */
export const unassignedPhotos = (
  catalog: ReadonlyMap<string, PdfReviewPhoto>,
  rows: readonly PdfImportRow[],
): PdfReviewPhoto[] => {
  const assigned = new Set(rows.flatMap((row) => photosOf(row)));
  return [...catalog.values()].filter((photo) => !assigned.has(photo.entryId));
};

export interface PdfPhotoMoveResult {
  status: PdfPhotoMoveStatus;
  rows: PdfImportRow[];
}

/**
 * Move one photo to a row, at an index when given and at the end otherwise.
 *
 * This is the move-only invariant's one implementation: the id is taken out
 * of every row before it is inserted into the target, so a row A → row B move
 * cannot leave a copy behind. A full target refuses the move and hands the
 * caller's array back untouched — the caller then shows the cap notice.
 * Moving a photo within its own row is a reorder, so a full row can still be
 * rearranged.
 */
export const movePdfPhoto = (
  rows: PdfImportRow[],
  entryId: string,
  toRowId: string,
  atIndex?: number,
): PdfPhotoMoveResult => {
  const target = rows.find((row) => row.rowId === toRowId);
  if (target === undefined) return { status: "missing", rows };

  const held = photosOf(target);
  const inTarget = held.includes(entryId);
  if (!inTarget && held.length >= MAX_ARTWORK_PHOTOS) {
    return { status: "full", rows };
  }

  return {
    status: inTarget ? "reordered" : "moved",
    rows: rows.map((row) => {
      const photos = photosOf(row);
      if (row.rowId !== toRowId) {
        return photos.includes(entryId)
          ? { ...row, photos: photos.filter((id) => id !== entryId) }
          : row;
      }
      const without = photos.filter((id) => id !== entryId);
      const index =
        atIndex === undefined
          ? without.length
          : Math.min(Math.max(atIndex, 0), without.length);
      const next = [...without];
      next.splice(index, 0, entryId);
      return { ...row, photos: next };
    }),
  };
};

/** Move one photo within its row: the array order is the display order. */
export const reorderPdfPhoto = (
  rows: PdfImportRow[],
  rowId: string,
  fromIndex: number,
  toIndex: number,
): PdfPhotoMoveResult => {
  const target = rows.find((row) => row.rowId === rowId);
  if (target === undefined) return { status: "missing", rows };

  const photos = photosOf(target);
  if (
    fromIndex < 0 ||
    fromIndex >= photos.length ||
    toIndex < 0 ||
    toIndex >= photos.length
  ) {
    return { status: "missing", rows };
  }
  if (fromIndex === toIndex) return { status: "reordered", rows };

  const next = [...photos];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return { status: "missing", rows };
  next.splice(toIndex, 0, moved);

  return {
    status: "reordered",
    rows: rows.map((row) =>
      row.rowId === rowId ? { ...row, photos: next } : row,
    ),
  };
};

/** Take a photo off its row; the derived tray then shows it again. */
export const removePdfPhoto = (
  rows: PdfImportRow[],
  entryId: string,
): PdfPhotoMoveResult => {
  const holder = rows.find((row) => photosOf(row).includes(entryId));
  if (holder === undefined) return { status: "missing", rows };

  return {
    status: "removed",
    rows: rows.map((row) =>
      row.rowId === holder.rowId
        ? {
            ...row,
            photos: photosOf(row).filter((id) => id !== entryId),
          }
        : row,
    ),
  };
};

/**
 * The two blocking photo rules, kept apart from `issues` because they are
 * relations between rows rather than facts about one artwork's fields.
 * `duplicateEntryIds` is the move-only invariant broken across a selection;
 * `overCapRowIds` is a row the cap never lets the UI build, but a restored or
 * hand-edited payload could still carry.
 */
export interface PdfPhotoGate {
  duplicateEntryIds: string[];
  overCapRowIds: string[];
}

export const pdfPhotoGate = (
  rows: readonly Pick<PdfImportRow, "rowId" | "photos">[],
): PdfPhotoGate => {
  const counts = new Map<string, number>();
  const overCapRowIds: string[] = [];
  for (const row of rows) {
    const photos = photosOf(row);
    if (photos.length > MAX_ARTWORK_PHOTOS) overCapRowIds.push(row.rowId);
    for (const entryId of photos) {
      counts.set(entryId, (counts.get(entryId) ?? 0) + 1);
    }
  }
  const duplicateEntryIds = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([entryId]) => entryId);
  return { duplicateEntryIds, overCapRowIds };
};

/**
 * The review values with every optional field as "": the shape
 * `validateImportRow` takes. `validateImportRow` is the CSV pipeline's one
 * validation entry point, so using it keeps the PDF and CSV messages
 * byte-identical to the Add/Edit forms'.
 */
const toImportRowValues = (
  values: PdfArtworkReviewValues,
): ImportRowValues => ({
  title: values.title,
  artistName: values.artistName,
  serie: values.serie ?? "",
  dateOfCreation: values.dateOfCreation ?? "",
  medium: values.medium ?? "",
  dimensions: values.dimensions ?? "",
  editions: values.editions ?? "",
  acquisitionDate: values.acquisitionDate ?? "",
  acquisitionPrice: values.acquisitionPrice ?? "",
  placeOfOrigin: values.placeOfOrigin ?? "",
  provenance: values.provenance ?? "",
  notes: values.notes ?? "",
  condition: values.condition ?? "",
  currentValue: values.currentValue ?? "",
});

/** Recompute every row's issues; the review table renders this list. */
export const attachPdfIssues = (
  rows: readonly PdfImportRow[],
): PdfReviewRow[] =>
  rows.map((row) => ({
    ...row,
    photos: photosOf(row),
    issues: validateImportRow(toImportRowValues(row.values)),
  }));

/** A blank row a member adds: blocked until both required fields are filled. */
export const newPdfRow = (): PdfImportRow => ({
  rowId: mintId(),
  values: pdfArtworkReviewValuesSchema.parse({}),
  photos: [],
});

/**
 * One row as the confirm route takes it: the artwork values, its stable
 * `rowId`, its source pages, and its assigned candidates in display order —
 * entry ids only, because the pixels already sit under the job's prefix and a
 * move is client state, never a copy or a re-upload.
 */
export const toConfirmRow = (row: PdfImportRow): PdfConfirmRow => ({
  ...toImportRowValues(row.values),
  status: row.values.status,
  availability: row.values.availability ?? null,
  rowId: row.rowId,
  photos: photosOf(row).map((entryId) => ({ entryId })),
  ...(row.sourcePages === undefined ? {} : { sourcePages: row.sourcePages }),
});

/** A row is importable when live validation found nothing to fix. */
export const isPdfRowImportable = (row: PdfReviewRow): boolean =>
  row.issues.length === 0;
