// The Selections list's sort, as one pure function: the order a collector sees,
// from the records and the sort state alone. No DOM and no component — what a
// screenshot cannot pin: that names fold case and accents and order numbers
// numerically, the same collation the artwork list uses; that "Last change"
// reads the wire timestamp rather than a Date; that a direction flips only the
// field's comparison and leaves the id tie-break ascending, so equal values
// never reshuffle with the direction; and that the caller's array is left
// untouched (it is React state, and sorting it in place would reorder the list
// behind the page's back).

import { describe, expect, it } from "vitest";
import {
  fromSelectionsSort,
  sortSelections,
  toSelectionsSort,
  type SelectionsSortState,
} from "@/components/manage/catalogue/selectionsSort";
import type { SelectionPageRow, Timestamp } from "@arcula/shared";

const at = (seconds: number): Timestamp => ({ seconds, nanoseconds: 0 });

const selection = (
  overrides: Partial<SelectionPageRow> & { id: string },
): SelectionPageRow => ({
  catalogueId: "catalogue1",
  name: "Untitled",
  isPublic: false,
  workCount: 0,
  coverUrls: [],
  createdAt: at(1),
  updatedAt: at(1),
  ...overrides,
});

const nameAsc: SelectionsSortState = { field: "name", direction: "asc" };
const nameDesc: SelectionsSortState = { field: "name", direction: "desc" };
const updatedAsc: SelectionsSortState = {
  field: "updatedAt",
  direction: "asc",
};
const updatedDesc: SelectionsSortState = {
  field: "updatedAt",
  direction: "desc",
};

/** The ids in sorted order — the whole answer, without the fixtures around it. */
const ids = (rows: SelectionPageRow[]): string[] => rows.map((row) => row.id);

describe("sortSelections", () => {
  // Unordered input, and the name order deliberately differs from the last
  // change order so a sorter reading the wrong field cannot pass by luck.
  const three = [
    selection({ id: "a", name: "Blue Nude", updatedAt: at(10) }),
    selection({ id: "b", name: "Apples", updatedAt: at(30) }),
    selection({ id: "c", name: "Cypress", updatedAt: at(20) }),
  ];

  it("orders by name ascending", () => {
    expect(ids(sortSelections(three, nameAsc))).toEqual(["b", "a", "c"]);
  });

  it("reverses the name order descending", () => {
    expect(ids(sortSelections(three, nameDesc))).toEqual(["c", "a", "b"]);
  });

  it("orders by last change, latest first and earliest first", () => {
    expect(ids(sortSelections(three, updatedDesc))).toEqual(["b", "c", "a"]);
    expect(ids(sortSelections(three, updatedAsc))).toEqual(["a", "c", "b"]);
  });

  it("folds case, accents and numbers the way the collector reads them", () => {
    const rows = [
      selection({ id: "d", name: "Dalí" }),
      selection({ id: "c", name: "dalí" }),
      selection({ id: "b", name: "Study 10" }),
      selection({ id: "a", name: "Study 2" }),
    ];

    // "Dalí" and "dalí" are one value under a base-sensitivity collation, so
    // the id tie-break decides their order; "Study 2" precedes "Study 10"
    // numerically instead of after it the way byte order would put it.
    expect(ids(sortSelections(rows, nameAsc))).toEqual(["c", "d", "a", "b"]);
  });

  it("breaks equal names and equal timestamps by id ascending, in both directions", () => {
    const rows = ["a", "b", "c"].map((id) =>
      selection({ id, name: "Untitled", updatedAt: at(5) }),
    );
    rows.push(selection({ id: "z", name: "Untitled", updatedAt: at(5) }));

    // Both fields are equal: the ids decide, and a direction must not flip
    // that — a tie is a tie in either direction.
    for (const sort of [nameAsc, nameDesc, updatedAsc, updatedDesc]) {
      expect(ids(sortSelections(rows, sort))).toEqual(["a", "b", "c", "z"]);
    }
  });

  it("returns a new array and leaves the input in the order it was given", () => {
    const rows = [
      selection({ id: "c", name: "Cypress" }),
      selection({ id: "a", name: "Apples" }),
    ];
    const before = [...rows];

    const sorted = sortSelections(rows, nameAsc);

    expect(sorted).not.toBe(rows);
    expect(ids(sorted)).toEqual(["a", "c"]);
    expect(rows).toEqual(before);
    expect(ids(rows)).toEqual(["c", "a"]);
  });
});

describe("the stored sort", () => {
  it.each([
    [{ field: "name", direction: "asc" }, "name-asc"],
    [{ field: "name", direction: "desc" }, "name-desc"],
    [{ field: "updatedAt", direction: "desc" }, "updated-desc"],
    [{ field: "updatedAt", direction: "asc" }, "updated-asc"],
  ] as const)("maps %o to %s and back", (sort, value) => {
    expect(toSelectionsSort(sort)).toBe(value);
    expect(fromSelectionsSort(value)).toEqual(sort);
  });
});
