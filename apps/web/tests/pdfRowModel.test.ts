import { describe, expect, it } from "vitest";
import {
  MAX_ARTWORK_PHOTOS,
  pdfArtworkReviewValuesSchema,
  type PdfCandidate,
  type PdfImportRow,
} from "@arcula/shared";
import {
  movePdfPhoto,
  pdfPhotoGate,
  photosOf,
  removePdfPhoto,
  reorderPdfPhoto,
  toConfirmRow,
  unassignedCandidates,
} from "@/components/manage/import/pdf/pdfRowModel";

/**
 * The review's photo state, as pure functions.
 *
 * Every rule here is ours: a candidate belongs to at most one row, a row keeps
 * at most ten, the array order is the display order and index 0 is the
 * primary. The page and the table both call these, so the invariant is one
 * function rather than one per interaction.
 */

const row = (
  rowId: string,
  photos: string[] = [],
  title = `Work ${rowId}`,
): PdfImportRow => ({
  rowId,
  values: pdfArtworkReviewValuesSchema.parse({
    title,
    artistName: "An Artist",
  }),
  photos,
});

const candidate = (entryId: string, page = 1): PdfCandidate => ({
  entryId,
  name: `Photo ${entryId}`,
  page,
  pages: [page],
  bounds: { x: 10, y: 10, width: 200, height: 150 },
  width: 400,
  height: 300,
  fullPage: false,
});

const ids = (rows: readonly PdfImportRow[]): string[] =>
  rows.flatMap((entry) => photosOf(entry));

describe("the row photo state", () => {
  it("reads an absent photos key as no photos", () => {
    expect(photosOf({ photos: undefined })).toEqual([]);
    expect(photosOf({ photos: ["a"] })).toEqual(["a"]);
  });

  it("derives the tray as the candidates no row holds, keeping their page", () => {
    const candidates = [
      candidate("a", 1),
      candidate("b", 2),
      candidate("c", 2),
    ];
    const rows = [row("row-0", ["b"])];

    expect(unassignedCandidates(candidates, rows)).toEqual([
      candidates[0],
      candidates[2],
    ]);
  });

  it("keeps an entry id in at most one row when moving between rows", () => {
    const rows = [row("row-0", ["a", "b"]), row("row-1", ["c"])];

    const moved = movePdfPhoto(rows, "a", "row-1");

    expect(moved.status).toBe("moved");
    expect(photosOf(moved.rows[0])).toEqual(["b"]);
    expect(photosOf(moved.rows[1])).toEqual(["c", "a"]);
    // Move-only: the same id appears once across the whole set.
    expect(ids(moved.rows).filter((entryId) => entryId === "a")).toHaveLength(
      1,
    );
  });

  it("appends a tray candidate at the end, or at the asked index", () => {
    const rows = [row("row-0", ["a"])];

    expect(photosOf(movePdfPhoto(rows, "b", "row-0").rows[0])).toEqual([
      "a",
      "b",
    ]);
    expect(photosOf(movePdfPhoto(rows, "b", "row-0", 0).rows[0])).toEqual([
      "b",
      "a",
    ]);
  });

  it("refuses an eleventh photo and leaves the rows untouched", () => {
    const full = row(
      "row-0",
      Array.from({ length: MAX_ARTWORK_PHOTOS }, (_, index) => `p${index}`),
    );
    const rows = [full];

    const moved = movePdfPhoto(rows, "extra", "row-0");

    expect(moved.status).toBe("full");
    // A refusal changes nothing: the caller's array is handed back as it was.
    expect(moved.rows).toBe(rows);
    expect(photosOf(moved.rows[0])).toHaveLength(MAX_ARTWORK_PHOTOS);
    expect(ids(moved.rows)).not.toContain("extra");
  });

  it("still reorders a full row rather than refusing it", () => {
    const full = row(
      "row-0",
      Array.from({ length: MAX_ARTWORK_PHOTOS }, (_, index) => `p${index}`),
    );

    const moved = movePdfPhoto([full], "p0", "row-0", 2);

    expect(moved.status).toBe("reordered");
    expect(photosOf(moved.rows[0])[2]).toBe("p0");
  });

  it("reorders within one row so index 0 is the primary", () => {
    const rows = [row("row-0", ["a", "b", "c"])];

    const moved = reorderPdfPhoto(rows, "row-0", 2, 0);

    expect(moved.status).toBe("reordered");
    expect(photosOf(moved.rows[0])).toEqual(["c", "a", "b"]);
  });

  it("ignores an out-of-range reorder", () => {
    const rows = [row("row-0", ["a", "b"])];

    expect(reorderPdfPhoto(rows, "row-0", 0, 9).status).toBe("missing");
    expect(reorderPdfPhoto(rows, "nope", 0, 1).status).toBe("missing");
  });

  it("removes a photo from its row, which returns it to the tray", () => {
    const rows = [row("row-0", ["a", "b"])];

    const removed = removePdfPhoto(rows, "a");

    expect(removed.status).toBe("removed");
    expect(photosOf(removed.rows[0])).toEqual(["b"]);
  });

  it("reports a move to an unknown row as missing", () => {
    const rows = [row("row-0", ["a"])];

    const moved = movePdfPhoto(rows, "a", "row-9");

    expect(moved.status).toBe("missing");
    expect(photosOf(moved.rows[0])).toEqual(["a"]);
  });
});

describe("the confirm gate's photo rules", () => {
  it("passes a clean selection", () => {
    expect(pdfPhotoGate([row("row-0", ["a"]), row("row-1", ["b"])])).toEqual({
      duplicateEntryIds: [],
      overCapRowIds: [],
    });
  });

  it("names an entry id assigned to two selected rows", () => {
    expect(
      pdfPhotoGate([row("row-0", ["a"]), row("row-1", ["a", "b"])]),
    ).toEqual({ duplicateEntryIds: ["a"], overCapRowIds: [] });
  });

  it("names a row holding more than the cap", () => {
    const over = row(
      "row-0",
      Array.from({ length: MAX_ARTWORK_PHOTOS + 1 }, (_, index) => `p${index}`),
    );

    expect(pdfPhotoGate([over])).toEqual({
      duplicateEntryIds: [],
      overCapRowIds: ["row-0"],
    });
  });
});

describe("the confirm payload", () => {
  it("sends every photo as an entry id in display order", () => {
    const confirm = toConfirmRow(row("row-0", ["c", "a", "b"], "Study"));

    expect(confirm.photos).toEqual([
      { entryId: "c" },
      { entryId: "a" },
      { entryId: "b" },
    ]);
    expect(confirm.rowId).toBe("row-0");
    expect(confirm.title).toBe("Study");
  });

  it("sends an empty list when the row kept none", () => {
    expect(toConfirmRow(row("row-0")).photos).toEqual([]);
  });
});
