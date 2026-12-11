# Selections manage view

**Status: as built.** This is the contract the shipped code implements for a
Catalogue's Selections list. It records the Selections manage view, its search,
sort and paging, and the card it renders — not the plan that produced them. The
parent issue settled the decisions; this document is what to read before
changing the list.

The product vocabulary is [GLOSSARY.md](../../GLOSSARY.md)'s: **Selection**,
**Catalogue**, **Artwork**, **Draft**, **Private**, **Protected**, **Public**,
**Visitor**, **Owner**, **Collaborator**, **Manage view** — the last
being the general term this spec uses for a surface's **Table** and **Grid**.

The design record:

- Parent spec: [#502](https://github.com/mixcas/arcula/issues/502) — the
  decisions this contract implements.
- Ticket: [#509](https://github.com/mixcas/arcula/issues/509) — landing the
  as-built record in the documentation tree.
- **No new ADR.** The feature changes no system-wide invariant: Selections stay
  a second gate over a Catalogue ([ADR-0015](../adr/0015-a-selection-is-a-second-gate-over-its-catalogue.md)),
  the API's list stays member-only, and the new state is browser preference and
  presentation. The one deliberate asymmetry — search on the server, sort and
  paging in the browser — is inherited from [the artworks manage
  view](artworks-manage-view.md) and recorded here rather than re-decided.

Where it lands:

- `apps/web/src/components/manage/catalogue/SelectionsPage.tsx` — loads the
  Catalogue and the list, owns the address's query and the debounce, and the
  create form.
- `apps/web/src/components/manage/catalogue/SelectionsList.tsx` — both views,
  the toolbar, the ticks, the count line, the pager and the delete dialogs.
- `apps/web/src/components/manage/catalogue/SelectionCard.tsx` — one Selection
  as a card.
- `apps/web/src/components/manage/catalogue/SelectionVisibilityBadge.tsx` —
  the one home for Private / Protected / Public.
- `apps/web/src/components/manage/catalogue/selectionsSort.ts` and `collator.ts`
  — the stored/runtime sort pair and the collation both manage lists share.
- `apps/web/src/components/manage/layout/CardGrid.tsx` — the two-column card
  grid shared with the dashboard.
- `apps/web/src/components/manage/ViewToggle.tsx` — the generalised Table/Grid
  control used by both manage surfaces.
- `apps/web/src/userSettings.ts` — the remembered view and sort.
- `apps/api/src/routes/selections.ts`, `selectionRead.ts` and
  `selectionCovers.ts` — the list's `q`, the filtered read and the covers.
- `packages/shared/src/schemas/selection.ts` and `artworkSearch.ts` — the
  required `coverUrls` row field and the name matcher.

## Problem Statement

The Selections list was a table and nothing else: name, visibility, artwork
count and last change, in one fixed order, with no way to narrow, reorder or
page it. As a Catalogue accumulated Selections, finding one meant scanning
every row, and a list that had been read alphabetically could not be read by
last change instead. The Catalogue's artworks had already answered the same
problem — a Table/Grid choice, a remembered sort and paging — and the dashboard
already rendered catalogues as rich cards. Selections was the last manage
surface that read as a raw database dump.

## Solution

Selections gains a **Manage view**: the existing **Table**, unchanged in
contract, and a **Grid** of horizontal cards. The Grid opens by default; the
chosen view is remembered per browser. One control switches between them, and
switching touches nothing else — the page, the sort and the ticks survive.

The list gains one search, one sort and paging. The search narrows by name on
the server and lives in the address. The sort (Name or Last change, ascending
or descending) and the paging (25 or 50) run in the browser over the returned
list. The sort is remembered; the page and page size are not.

Both the Selections list and the dashboard render through the same two-column
card grid, so a Selection card and a catalogue card are the same size and shape
at the same width. A grid holding a single card — including the last page of a
longer list — gives it the whole row at every viewport, because two columns
would leave the only card at half width.

## Implementation Decisions

### The manage view

The toggle is a controlled `SegmentedControl` announced as a radio group named
**"Selections manage view"**, with two icon segments, **Table** and **Grid**,
each carrying a tooltip and an accessible name. The generalised component takes
the group's name and the two segment labels from its caller, so the artworks
list keeps its own **"Artworks manage view"** and its existing tests unmodified.

The view is a remembered browser preference, not a route or a server fact. It
defaults to **Grid**, as the artworks list does now, so the first server and
client frame agree before settings are read.
Settings are read in an effect after mount, never during render. The view is
per browser and global across Catalogues, stored with the sort in the one
versioned settings object; its parser is total and per-key, so a corrupt view
falls back alone and an older stored object keeps working. The stored version
does not change.

The page and the page size are **not** remembered: the page starts at 1 and the
size at the first offered value, 25. A visit begins at page 1 every time.

### Search, sort and paging

**Search is server-side; sort and paging are browser-side.** This asymmetry is
deliberate and inherited from [the artworks manage view](artworks-manage-view.md):
the artwork list accepts `limit`/`offset`/`sort` on the server, but its client
never sends them, and Selections does not pretend it is different. The list is
small enough that sorting and slicing it in the browser is cheap; a server
`total`, `limit`, `offset` or `sort` for Selections would be a new contract with
no current consumer. The next person to touch this list should read that
sentence before "tidying" one half into the other.

The query lives in the address as `?q=`, so a result is reloadable,
bookmarkable and shareable, and Back/Forward moves between committed searches.
The page reads `q` on every render; typing commits after a **300 ms pause** with
a **history replace**, so a pause is not a Back step while the address still
carries the query. Clearing the input removes `q` and cancels a commit still
waiting on the debounce. The caps are the artworks' — 200 characters, 10 words —
and a query past either is explained inline and never sent. The same shared
normalisation folds case and accents, splits terms and requires every term.

On the server the optional `q` is parsed after the membership check, so a
stranger gets the same not-found whatever the query. It narrows the list by
**name only**: the description is not searched because neither view renders it,
and a match no one can see reads as a bug. Filtering happens before counts and
covers are computed, so both are paid for only the rows returned. A malformed or
over-cap query answers the same 400 problem shape as the artworks list, with the
error attributed to `q`. Absent, empty and whitespace-only `q` are no search at
all.

Sort is one select in the toolbar, visible in **both** layouts because the Table
deliberately has no sortable headers. It offers Name A–Z (the default), Name
Z–A, Newest first and Oldest first. Name order goes through the one shared
`Intl.Collator` (`sensitivity: "base"`, `numeric: true`), so case, accents and
numbers fold exactly as they do for an artwork's title; equal names and equal
last-change stamps tie-break by Selection id ascending in both directions. The
whole filtered list is sorted once and the visible page is sliced from the
result — sorting only the page would reorder one page and leave the rest in a
nonsense order. The input array is never mutated. The chosen sort is remembered
per browser.

Paging offers **25** and **50**, initialised from the first offered value. The
Grid carries its own footer: the per-page control on the left and the pager on
the right. The Table keeps its datatable footer, whose page-size control is
labelled **"Selections per page"**; its pager is omitted on a one-page list and
the page-size control stays. When a delete or a filter shortens the list, the
page is clamped to the highest valid page rather than showing an empty page.

### The card

A Selection card is the dashboard catalogue card's composition, scaled:

- **Media panel** on the left — a third of the width, capped at 320px, tinted
  with the source Catalogue's kind shade. The name's first character is painted
  as a monogram and the panel is marked decorative (`aria-hidden`), because the
  name heading identifies the card.
- **Up to four covers**, painted absolutely over the monogram in the curator's
  order: the rule is `selection_works.position`, then artwork id, exactly as
  the works read orders them. The mosaic chooses its layout from the surviving
  tiles and never leaves an empty cell. Tiles are lazy, empty-alt and crop to
  one rhythm. A tile whose request fails is dropped and the layout recomputes
  for the remainder; failure is tracked per URL, so a refreshed list carrying
  different works paints them, and the monogram returns when none survives.
  The panel keeps the same reserved box whether or not covers render, so the
  card does not jump as images arrive.
- **Copy column**, top to bottom: the name as an `h2` and the card's **one real
  link**, stretched over the whole card by the shared `card__stretched-link`
  rule, so clicking anywhere opens the Selection while the title keeps normal
  link behaviour (new tab, copied address, status-bar preview); a row of the
  visibility badge and the artwork count ("1 artwork", "12 artworks"); a
  dimmed **"Changed … ago"** line carrying the relative time; and the actions.
- **Actions**: **Web** and **Public PDF** as plain new-tab links with
  `rel="noopener noreferrer"`, then **Delete**. Both visitor links are rendered
  for every Selection, a private one included: its public page says "This
  selection is private." rather than 404ing, which is the honest outcome of
  following the link. Delete uses the same confirmation as the table.
- **Tick checkbox** in the card's top-right corner, above the stretched link
  and named after the Selection, as Delete is, so a screen reader can tell one
  card's controls from another's. Every interactive child is raised above the
  stretched link.

A card shows no description and no other public link. The table's row keeps its
own grammar: the name is plain text, and the pinned **Open** action is the link.

Both layouts share one list of ticked ids, so a card's checkbox and a table
row's checkbox cannot disagree. Select all exists only in the Grid, is
**page-scoped**, and flips to **Clear selection** when the page is fully ticked;
the Table keeps its header checkbox. The count line always counts the whole
filtered list, not the page, and appends "— N selected" when anything is
ticked.

### States and copy

- Before the first list answer the count is not known, so the list says
  **"Searching…"** under a committed query and **"Loading selections…"**
  otherwise.
- While a read is in flight over rows already shown, the count line adds
  **"Updating results…"** and the cards stay on screen, dimmed, with the list
  marked busy. No skeleton is introduced.
- Once settled, the count reads **"N selections"** (or "1 selection"), or
  **"Found N selections"** while a query is committed.
- A completed search matching nothing is its own panel: **"No selections match
  “q”."** with **Clear search**. It is never the empty-catalogue state.
- A Catalogue with no Selections at all keeps the existing empty panel —
  "No selections yet", its explanation and **Create your first selection** —
  which the page owns rather than the list.
- A failed read keeps the rows already shown and shows an alert titled
  **"Could not search selections"** or **"Could not load selections"** with the
  reason and **Retry**. With no rows to keep, the alert takes the list's place
  and no empty panel is claimed.
- Every list read carries a request id; an answer from an older query is
  **discarded**, however the network ordered them.

### Reset rules

| Change                 | Page  | Ticks   | View | Sort |
| ---------------------- | ----- | ------- | ---- | ---- |
| A query commits        | 1     | cleared | kept | kept |
| The sort changes       | 1     | kept    | kept | new  |
| The view changes       | kept  | kept    | new  | kept |
| The page changes       | new   | kept    | kept | kept |
| The page size changes  | kept  | kept    | kept | kept |
| A bulk delete succeeds | stays | cleared | kept | kept |
| A delete is cancelled  | kept  | kept    | kept | kept |
| A bulk delete fails    | stays | cleared | kept | kept |

A committed query is a fresh view: ticked ids are keyed by a query-transition
token, so A→B→A is two transitions rather than a return to A's ticks, and the
page is keyed by the same token. A successful single-row delete drops that row
from the refetched list and its tick with it; a failed bulk delete also clears
the ticks it cannot trust and re-reads before saying what remains.

### The list's data

The list row gains `coverUrls`: an array of at most four media URLs,
**required** rather than optional, so a producer cannot silently omit it and a
consumer cannot silently render nothing. The empty array is the one encoding of
"nothing usable".

Covers are the selection's works in the curator's order, not newest-first: a
Selection is a curated sequence, unlike the dashboard's catalogue covers, whose
rule is the four most recently created live works. Works without a usable
primary photo or without the square small variant are skipped so the four slots
backfill with the next works — the same rule the dashboard's cover read follows.
The URLs are **catalogue-scoped**, not selection-scoped, because this list is
member-only and a Draft's photo is already readable through the Catalogue's own
media scope. A future public surface would need the Selection's scope so a Draft
shown by a public Selection can load; the code comment says so.

No `total`, `limit` or `offset` joins the envelope: the web does not page on the
server, so the change stays additive to a non-strict object.

## Testing Decisions

A good test here asserts what changes only when we change it: that the list
answers the query, that a card links where it claims, that the page resets when
a search commits. It does not assert Mantine's internals, a card's exact DOM, or
that a component rendered. The mutation bar applies: change the line the test
names and it must fail.

The seams are the existing ones; the four new presentational modules (the card
grid, the Selection card, the extracted toggle and the extracted badge) get no
test file of their own because the surfaces exercise them.

- **API — the selections list route.** `apps/api/tests/selections.api.test.ts`
  drives the real app and database: `q` matching by name alone with case and
  accent folding and every-term narrowing, the description left out, blank and
  whitespace-only `q` treated as no search, both cap edges and the 400's
  `fields.q`, the stranger's not-found whatever `q` is, covers in curator order
  and capped at four, backfill past photo-less and variant-less works, the empty
  array on every row, and the catalogue-scoped media URL.
- **Web — the Selections page.** `apps/web/tests/selectionsPage.test.tsx`
  renders the page with the transport stubbed: Grid by default and the named
  toggle, the remembered view and sort, the table's unchanged contract, the
  card's link targets and new-tab attributes, its checkbox and Delete names,
  the visibility words, the mosaic and its failure handling, the two column
  counts, the debounced address commit as a replace, reload and Back/Forward,
  the counts and every state, Retry and a discarded stale answer, every reset
  rule, select-all's page scope, the two delete flows, and the canonical slug
  rewrite.
- **Pure — the total functions.** `apps/web/tests/userSettings.test.ts` pins the
  two new keys and a corrupt store; `apps/web/tests/selectionsSort.test.ts` pins
  the comparator's ordering, tie-break and non-mutation;
  `packages/shared/tests/artworkSearch.test.ts` pins the matcher and the caps
  the route reuses.

## Out of Scope

- Server-side `limit`/`offset`/`sort` for Selections, and a `total` in the
  envelope.
- Any database index or migration for the list. Browser-side paging and
  filtering need none; pushing the search into SQL would need
  `(catalogueId, deletedAt, name)` and would ship as its own change.
- Searching a Selection's description.
- Facets.
- Sortable table headers for Selections. The sort control is one dropdown
  visible in both layouts.
- A view toggle or search on the dashboard. `/manage` changes density only.
- Skeleton loaders.
- The rest of a Selection's manage page: its ordered works list, its settings
  and its publish flow.
- Per-Catalogue views or sorts; the preferences are per browser, global across
  Catalogues.

## Further Notes

- **The load-bearing sentence is the asymmetry**: search is server-side while
  sort and paging are not. It is inherited from the artworks manage view,
  deliberate, and stated here so the next change does not move one half alone.
- The shared grid paints one column on the server and the first client frame,
  then reflows to two above the medium breakpoint (Mantine's `md`, 62em) after
  mount when it holds more than one card — the same accepted trade the artwork
  grid makes. A single-card grid stays one wide column. Reading the viewport
  during the first render would make hydration disagree with the server.
- Four covers in curator order is the one thing a Selection card does not share
  with the dashboard's newest-first mosaic; every other panel and copy-column
  mechanic is the dashboard card's, and the shared rule keeps them from
  drifting.
