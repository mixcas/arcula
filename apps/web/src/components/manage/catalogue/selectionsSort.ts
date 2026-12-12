import { timestampMillis, type SelectionPageRow } from "@arcula/shared";
import { textCollator } from "./collator";

/**
 * The sort as the settings spell it. Flat strings rather than the runtime
 * `{ field, direction }` because this is stored text: a flat value is one
 * comparison to validate, and it cannot carry a field we do not have.
 */
export type SelectionsSort =
  "name-asc" | "name-desc" | "updated-desc" | "updated-asc";

/** The two fields the one Sort select offers, as the runtime state names them. */
type SelectionsSortField = "name" | "updatedAt";

type SortDirection = "asc" | "desc";

/** The runtime sort the list holds, its select reads and its comparator takes. */
export interface SelectionsSortState {
  field: SelectionsSortField;
  direction: SortDirection;
}

/**
 * Every order the select offers, in the order it lists them. The labels are the
 * member's words, not the stored ones; `updatedAt` descending is "Newest first"
 * because "last change" is the moment the row was last edited.
 */
export const SELECTIONS_SORT_OPTIONS: readonly {
  value: SelectionsSort;
  label: string;
}[] = [
  { value: "name-asc", label: "Name A–Z" },
  { value: "name-desc", label: "Name Z–A" },
  { value: "updated-desc", label: "Newest first" },
  { value: "updated-asc", label: "Oldest first" },
];

/** The stored vocabulary, as values the parser can validate against. */
export const SELECTIONS_SORT_VALUES: readonly SelectionsSort[] =
  SELECTIONS_SORT_OPTIONS.map((option) => option.value);

/**
 * Reads the runtime sort as the stored one. The pair is total in both
 * directions — two fields times two directions — so there is no fallback here
 * to hide a new field behind.
 */
export const toSelectionsSort = (sort: SelectionsSortState): SelectionsSort =>
  `${sort.field === "updatedAt" ? "updated" : "name"}-${sort.direction}`;

/** And back: the runtime sort the select and the shared state use. */
export const fromSelectionsSort = (
  value: SelectionsSort,
): SelectionsSortState => {
  const [field, direction] = value.split("-");
  return {
    field: field === "updated" ? "updatedAt" : "name",
    direction: direction === "desc" ? "desc" : "asc",
  };
};

/**
 * Sorts a whole Selections list for display: the field first, then the id.
 *
 * Both views sort the entire set and page the sorted result — sorting only the
 * visible page would reorder one page and leave the list in a nonsense order.
 * Names go through the shared `textCollator`, so a Selection reads in the same
 * order an artwork's title would. The id tie-break keeps equal names or equal
 * timestamps from reshuffling between renders, and it stays ascending in both
 * directions: a direction flips the field's comparison, not the identity of a
 * tie. The input is never mutated — it is React state, and an in-place sort
 * would reorder the list behind the page's back.
 */
export const sortSelections = (
  rows: readonly SelectionPageRow[],
  sort: SelectionsSortState,
): SelectionPageRow[] =>
  [...rows].sort((a, b) => {
    const result =
      sort.field === "name"
        ? textCollator.compare(a.name, b.name)
        : timestampMillis(a.updatedAt) - timestampMillis(b.updatedAt);
    if (result !== 0) {
      return sort.direction === "asc" ? result : -result;
    }
    return a.id.localeCompare(b.id);
  });
