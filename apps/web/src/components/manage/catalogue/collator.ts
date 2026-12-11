/**
 * The one collation both manage lists sort names with.
 *
 * Title, artist and Selection name are free text in any language, so sorting
 * goes through one collator rather than `<`/`>`: `sensitivity: "base"` folds
 * case and accents ("Dali" and "Dalí" land together) — and because the
 * collator is case-blind, each list's id tie-break, not the input order,
 * decides which of the two comes first. `numeric: true` orders "Study 2"
 * before "Study 10" instead of lexicographically after it.
 *
 * It lives alone so the two comparators cannot drift: artwork and Selection
 * names must read in the same order, and a second collator would be a second
 * answer to the same question.
 */
export const textCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});
