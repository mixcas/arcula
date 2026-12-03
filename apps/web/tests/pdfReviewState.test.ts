// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import {
  pdfArtworkReviewValuesSchema,
  type PdfImportRow,
} from "@arcula/shared";
import {
  clearReviewState,
  mergeReviewRows,
  readReviewState,
  reviewStateKey,
  writeReviewState,
} from "@/components/manage/import/pdf/pdfReviewState";

/**
 * The reload's client half: which saved row wins, which server row appends,
 * and what a poisoned key does. This is the seam the page hydrates through,
 * so the same tests cover both a hand-edited storage and a real reload.
 */

const row = (
  rowId: string,
  values: Record<string, string>,
  photos?: string[],
): PdfImportRow => ({
  rowId,
  values: pdfArtworkReviewValuesSchema.parse(values),
  ...(photos === undefined ? {} : { photos }),
});

const study = row(
  "row-0",
  { title: "Study in Red", artistName: "Alfredo Ramos" },
  ["c1"],
);
const blue = row("row-1", { title: "Blue Nude", artistName: "Marta Cas" }, [
  "c2",
]);

afterEach(() => localStorage.clear());

describe("merging a saved review over the server's rows", () => {
  it("keeps the saved values and assignment for a row the server also has", () => {
    const saved = [
      row("row-0", { title: "Study in Red (1985)", artistName: "Ramos" }, [
        "c2",
        "c1",
      ]),
    ];

    const merged = mergeReviewRows([study], saved, new Set(["c1", "c2"]));

    expect(merged).toHaveLength(1);
    expect(merged[0]?.values.title).toBe("Study in Red (1985)");
    expect(merged[0]?.photos).toEqual(["c2", "c1"]);
  });

  it("appends a server row the saved set did not know, after the saved order", () => {
    const saved = [study];

    const merged = mergeReviewRows([study, blue], saved, new Set(["c1", "c2"]));

    expect(merged.map((entry) => entry.rowId)).toEqual(["row-0", "row-1"]);
  });

  it("appends a saved row the retry's server result no longer carries", () => {
    const added = row("added-by-member", {
      title: "Added by hand",
      artistName: "Marta Cas",
    });

    const merged = mergeReviewRows([study], [study, added], new Set(["c1"]));

    expect(merged.map((entry) => entry.rowId)).toEqual([
      "row-0",
      "added-by-member",
    ]);
  });

  it("drops a photo id that is no longer in the candidate or scan catalog", () => {
    const saved = [
      row("row-0", { title: "Study in Red", artistName: "Alfredo Ramos" }, [
        "gone",
        "kept",
      ]),
    ];

    const merged = mergeReviewRows([], saved, new Set(["kept"]));

    expect(merged[0]?.photos).toEqual(["kept"]);
  });
});

describe("the job-scoped review draft", () => {
  it("round-trips rows and selection under a catalogue- and job-scoped versioned key", () => {
    const draft = { rows: [study], selectedRowIds: ["row-0"] };
    writeReviewState("c1", "job1", draft);

    expect(localStorage.getItem(reviewStateKey("c1", "job1"))).not.toBeNull();
    expect(reviewStateKey("c1", "job2")).not.toBe(reviewStateKey("c1", "job1"));
    expect(readReviewState("c1", "job1")).toEqual(draft);
    expect(readReviewState("c1", "job2")).toBeNull();
  });

  it("discards malformed JSON instead of hydrating a half-built table", () => {
    localStorage.setItem(reviewStateKey("c1", "job1"), "{not json");

    expect(readReviewState("c1", "job1")).toBeNull();
    expect(localStorage.getItem(reviewStateKey("c1", "job1"))).toBeNull();
  });

  it("discards a row shape from another version", () => {
    localStorage.setItem(
      reviewStateKey("c1", "job1"),
      JSON.stringify({
        rows: [{ rowId: "row-0", values: { title: 7 } }],
        selectedRowIds: [],
      }),
    );

    expect(readReviewState("c1", "job1")).toBeNull();
  });

  it("clears only the job it was told to clear", () => {
    writeReviewState("c1", "job1", {
      rows: [study],
      selectedRowIds: ["row-0"],
    });
    writeReviewState("c1", "job2", { rows: [blue], selectedRowIds: ["row-1"] });

    clearReviewState("c1", "job1");

    expect(readReviewState("c1", "job1")).toBeNull();
    expect(readReviewState("c1", "job2")).toEqual({
      rows: [blue],
      selectedRowIds: ["row-1"],
    });
  });
});
