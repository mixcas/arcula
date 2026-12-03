// Merging the chunks' rows across their one-page overlap.
//
// A work that straddles pages 20/21 is read twice: once by the `1..20` chunk
// and once by `20..39`. Two rows are the same work when both name the
// boundary page in `sourcePages` and their normalised `(title, artistName)`
// is identical and the title is not "Untitled". Anything ambiguous — two
// "Untitled" works on the boundary, or two rows sharing a key — is kept
// separate and flagged, because a wrong merge loses a work and a duplicate
// costs one deselection.
//
// Pure: no I/O, no model, no database.

import { type PdfModelArtwork } from "@arcula/shared";
import { PDF_IMPORT_FIELDS } from "./prompt";
import type { ChunkRows } from "./analyze";

export interface MergedArtwork extends PdfModelArtwork {
  /** Set when the boundary could not be resolved; Review flags the row. */
  possibleDuplicate?: boolean;
}

/** Lowercase, punctuation and runs of whitespace collapsed, trimmed. */
const normaliseMergeText = (value: string | undefined): string =>
  (value ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The pair the boundary merge compares. Artist may be blank (a Portfolio). */
const mergeKey = (row: PdfModelArtwork): string =>
  `${normaliseMergeText(row.title)}|${normaliseMergeText(row.artistName)}`;

const isUntitled = (row: PdfModelArtwork): boolean =>
  normaliseMergeText(row.title) === "untitled";

/** A row that may merge: a real title, and not already flagged ambiguous. */
const isMergeable = (row: MergedArtwork): boolean =>
  row.possibleDuplicate !== true &&
  normaliseMergeText(row.title) !== "" &&
  !isUntitled(row);

const pageSet = (row: PdfModelArtwork): Set<number> =>
  new Set(row.sourcePages ?? []);

const unionPages = (
  left: readonly number[] | undefined,
  right: readonly number[] | undefined,
): number[] | undefined => {
  if (left === undefined && right === undefined) return undefined;
  return [...new Set([...(left ?? []), ...(right ?? [])])].sort(
    (a, b) => a - b,
  );
};

/** The first row wins a field both state; the second fills only blanks. */
const combine = (
  left: MergedArtwork,
  right: PdfModelArtwork,
): MergedArtwork => {
  const merged: MergedArtwork = { ...left };
  for (const field of PDF_IMPORT_FIELDS) {
    if (merged[field] === undefined && right[field] !== undefined) {
      merged[field] = right[field];
    }
  }
  merged.sourcePages = unionPages(left.sourcePages, right.sourcePages);
  return merged;
};

/**
 * Flatten the succeeded chunks into one review row list. Chunks are in plan
 * order; each boundary is the next chunk's first page, which is also the
 * previous chunk's last page.
 */
export function mergeChunkRows(chunks: readonly ChunkRows[]): MergedArtwork[] {
  if (chunks.length === 0) return [];

  let rows: MergedArtwork[] = chunks[0].rows.map((row) => ({ ...row }));

  for (let index = 1; index < chunks.length; index += 1) {
    const boundary = chunks[index].fromPage;
    const right: MergedArtwork[] = chunks[index].rows.map((row) => ({
      ...row,
    }));

    const leftAtBoundary = rows.filter(
      (row) => isMergeable(row) && pageSet(row).has(boundary),
    );
    const rightAtBoundary = right.filter(
      (row) => isMergeable(row) && pageSet(row).has(boundary),
    );

    const keys = new Set([
      ...leftAtBoundary.map(mergeKey),
      ...rightAtBoundary.map(mergeKey),
    ]);

    const consumed = new Set<number>();
    for (const key of keys) {
      const leftGroup = leftAtBoundary.filter((row) => mergeKey(row) === key);
      const rightGroup = rightAtBoundary
        .map((row, rightIndex) => ({ row, rightIndex }))
        .filter(({ row }) => mergeKey(row) === key);
      if (leftGroup.length === 0 || rightGroup.length === 0) continue;

      if (leftGroup.length === 1 && rightGroup.length === 1) {
        const merged = combine(leftGroup[0], rightGroup[0].row);
        const at = rows.indexOf(leftGroup[0]);
        rows[at] = merged;
        consumed.add(rightGroup[0].rightIndex);
      } else {
        // Two rows on the same key are not the same work we can prove:
        // keep both and let the member decide.
        for (const row of leftGroup) row.possibleDuplicate = true;
        for (const { row } of rightGroup) row.possibleDuplicate = true;
      }
    }

    // Untitled works never merge: "Untitled" is not an identity. When both
    // sides carry one on the boundary page the pair is ambiguous, so both
    // stay and both are flagged.
    const leftUntitled = rows.filter(
      (row) => pageSet(row).has(boundary) && isUntitled(row),
    );
    const rightUntitled = right.filter(
      (row) => pageSet(row).has(boundary) && isUntitled(row),
    );
    if (leftUntitled.length > 0 && rightUntitled.length > 0) {
      for (const row of leftUntitled) row.possibleDuplicate = true;
      for (const row of rightUntitled) row.possibleDuplicate = true;
    }

    rows = [
      ...rows,
      ...right.filter((_, rightIndex) => !consumed.has(rightIndex)),
    ];
  }

  return rows;
}
