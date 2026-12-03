import { z } from "zod";
import { pdfImportRowSchema, type PdfImportRow } from "@arcula/shared";

/**
 * The review's member-made state: edits, moves, reorders, removals, added rows
 * and the current selection, remembered per job in this browser.
 *
 * Why `localStorage` and not a route: the server stores the linker's output —
 * rows, source pages, candidate metadata and the photos it assigned — but a
 * move is *client* state in this slice (`docs/specs/pdf-import.md`: move-only
 * reassignment, and the route list has no save endpoint). The acceptance still
 * asks a reload to restore the same rows, candidates, assignments and
 * selection, so the serialisable draft is kept under a job-scoped key and
 * merged back after the job read. A new route would be a second source of
 * truth for the same rows and would have to be told about every drag; the key
 * is scoped to the uploader's job id, so two members' imports never share it.
 *
 * The key carries the schema version. Every access is guarded because a
 * browser can refuse `localStorage` outright (Safari private mode throws on
 * the property itself), and malformed JSON or a draft shape from an older
 * version is discarded rather than allowing a half-hydrated table.
 */
const REVIEW_STATE_VERSION = 2;

export interface PdfReviewDraft {
  rows: PdfImportRow[];
  /** The rows the member had ticked for import when the draft was written. */
  selectedRowIds: string[];
}

const reviewDraftSchema = z
  .object({
    rows: z.array(pdfImportRowSchema),
    selectedRowIds: z.array(z.string()),
  })
  .strict();

export const reviewStateKey = (catalogueId: string, jobId: string): string =>
  `arcula.pdf-import.review.v${REVIEW_STATE_VERSION}.${catalogueId}.${jobId}`;

/** The saved draft for this job, or `null` when nothing readable is stored. */
export const readReviewState = (
  catalogueId: string,
  jobId: string,
): PdfReviewDraft | null => {
  let raw: string | null;
  try {
    raw = localStorage.getItem(reviewStateKey(catalogueId, jobId));
  } catch {
    return null;
  }
  if (raw === null) return null;

  try {
    const parsed = reviewDraftSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // A truncated or hand-edited value is not an import; fall through to clear.
  }
  clearReviewState(catalogueId, jobId);
  return null;
};

/** Best effort: a full or blocked storage leaves this session still correct. */
export const writeReviewState = (
  catalogueId: string,
  jobId: string,
  draft: PdfReviewDraft,
): void => {
  try {
    localStorage.setItem(
      reviewStateKey(catalogueId, jobId),
      JSON.stringify(draft),
    );
  } catch {
    // A review draft is not worth a failed page.
  }
};

export const clearReviewState = (catalogueId: string, jobId: string): void => {
  try {
    localStorage.removeItem(reviewStateKey(catalogueId, jobId));
  } catch {
    // Nothing to do: the page state in memory is already the source of truth.
  }
};

/**
 * Merge the server's job rows with this browser's saved review rows.
 *
 * The saved row is the source of truth for every `rowId` it holds: the member
 * moved its photos and edited its cells, and the server never saw either. A
 * server row that appeared later — a retry appending the works from the pages
 * that had failed — is kept and appended, because the saved set cannot know
 * it. A photo id the current candidate or scan catalog no longer contains is
 * dropped: a retry can change the extracted set, and an id that cannot be
 * previewed or promoted must not reach Confirm.
 */
export const mergeReviewRows = (
  serverRows: readonly PdfImportRow[],
  savedRows: readonly PdfImportRow[],
  photoIds: ReadonlySet<string>,
): PdfImportRow[] => {
  const savedByRowId = new Map(savedRows.map((row) => [row.rowId, row]));
  const serverRowIds = new Set(serverRows.map((row) => row.rowId));

  const merged = serverRows.map((row) => savedByRowId.get(row.rowId) ?? row);
  for (const saved of savedRows) {
    if (!serverRowIds.has(saved.rowId)) merged.push(saved);
  }

  return merged.map((row) =>
    row.photos === undefined
      ? row
      : { ...row, photos: row.photos.filter((id) => photoIds.has(id)) },
  );
};
