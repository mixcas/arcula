import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Group,
  Paper,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import {
  IconBorderAll,
  IconFilePlus,
  IconLayoutGrid,
  IconLibraryPlus,
  IconTrash,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { artworkService } from "@/services/artworkService";
import ArtworksTable from "@/components/manage/catalogue/ArtworksTable";
import ArtworksGrid from "@/components/manage/catalogue/ArtworksGrid";
import ViewToggle from "@/components/manage/ViewToggle";
import type { ViewToggleSegment } from "@/components/manage/ViewToggle";
import AddToSelectionModal from "@/components/manage/catalogue/AddToSelectionModal";
import { checkedOrder } from "@/components/manage/catalogue/curationOrder";
import {
  RECORDS_PER_PAGE_OPTIONS,
  sortArtworks,
  type SortState,
} from "@/components/manage/catalogue/artworksSort";
import {
  DEFAULT_USER_SETTINGS,
  fromArtworksSort,
  readUserSettings,
  toArtworksSort,
  writeArtworksSort,
  writeArtworksView,
  type ArtworksView,
} from "@/userSettings";
import { parseId } from "@arcula/shared";
import type { Artwork } from "@arcula/shared";

// Stable id for the single delete dialog this list can have open. Passing it
// to openConfirmModal means a second click cannot stack a second dialog on top
// of the first (the modals manager ignores an OPEN for an id already in its
// state), and it is what the pending/error updates below address. It lives here
// rather than on the row that opens it, because a row delete and a bulk delete
// are the same dialog and the same write.
const DELETE_MODAL_ID = "delete-artworks";

// The shared toggle's two segments for this surface: the icons it has always
// shown, under the labels this page names them.
const ARTWORKS_VIEW_SEGMENTS: readonly [
  ViewToggleSegment<ArtworksView>,
  ViewToggleSegment<ArtworksView>,
] = [
  { value: "table", label: "Table", icon: IconBorderAll },
  { value: "grid", label: "Grid", icon: IconLayoutGrid },
];

// Exactly the four orders the Grid's select offers, in the settings' own
// spelling, so the select writes what is remembered without a second
// vocabulary.
const SORT_OPTIONS = [
  { value: "title-asc", label: "Title A-Z" },
  { value: "title-desc", label: "Title Z-A" },
  { value: "artist-asc", label: "Artist name A-Z" },
  { value: "artist-desc", label: "Artist name Z-A" },
] as const;

interface ArtworksListProps {
  artworks: Artwork[];
  /** The "{slug}-{id}" catalogue param, reused verbatim in the row links. */
  catalogueParam: string;
  /** Refetch the list — called after a delete so the row disappears. */
  onDeleted: () => Promise<void> | void;
  /** The committed Catalogue search; "" (the default) means no search. */
  searchQuery?: string;
  /** A list read is in flight. The previous rows stay on screen. */
  fetching?: boolean;
  /** False until the first list read has answered, success or failure. */
  listSettled?: boolean;
  /** The list read failed; the previous rows stay when there are any. */
  searchError?: string | null;
  /** Ask for the current query's list again, after a failure. */
  onRetry?: () => void;
  /** Leave the search: remove `q` and show the whole catalogue. */
  onClearSearch?: () => void;
  /** Whether this catalogue records a work's market state. */
  showAvailability?: boolean;
}

/**
 * The owner-facing artwork list: everything around the artworks themselves and
 * nothing about how they are drawn.
 *
 * It owns the count, the selection, the sort, the page, the page size and the
 * view, the delete confirmation and the three states the catalogue page hands
 * down (fetching, not settled, failed) — so that the two presentations of the
 * same catalogue share one state instead of keeping a parallel copy.
 * `ArtworksTable` and `ArtworksGrid` render the page they are given.
 *
 * Four things about it are not obvious from the markup:
 *
 * - **The sort and the page are separate from the query.** A committed query is
 *   a fresh view — page 1, nothing selected, and a token that makes A→B→A count
 *   as two transitions rather than a return to A's old page — but the sort
 *   deliberately survives it: searching must not reorder the rows being read.
 * - **Sorting happens over the whole set.** The page is sliced from the sorted
 *   result; sorting the visible page instead would merely reorder one page and
 *   leave the catalogue in a nonsense order.
 * - **The view and the sort are remembered.** They are seeded from one browser
 *   settings object and written back at the one point either sort control
 *   changes them, so the Table's headers and the Grid's select cannot disagree.
 *   Switching the view touches no other state, so the page, the selection and
 *   the scroll position survive it.
 * - **Deleting is a soft delete.** `deletedAt` is stamped server-side and the
 *   record is kept, which is why the delete is one bulk request rather than a
 *   row-per-call and why it is reversible later.
 */
const ArtworksList: React.FC<ArtworksListProps> = ({
  artworks,
  catalogueParam,
  onDeleted,
  searchQuery = "",
  fetching = false,
  listSettled = true,
  searchError = null,
  onRetry,
  onClearSearch,
  showAvailability = false,
}) => {
  const queryKey = searchQuery.trim();
  const searchActive = queryKey !== "";

  // A committed query is a fresh view: page 1, nothing selected. The token
  // below is bumped on every transition, so A→B→A counts as two transitions
  // rather than a return to the page and selection A had before. Adjusting
  // state during render is React's supported pattern for state derived from
  // props; an effect would paint the previous query's page first.
  const [queryTransition, setQueryTransition] = useState({
    query: queryKey,
    token: 0,
  });
  let resetToken = queryTransition.token;
  if (queryTransition.query !== queryKey) {
    resetToken += 1;
    setQueryTransition({ query: queryKey, token: resetToken });
  }

  // Page and selection belong to that transition. The stored value still
  // carries the previous token, so it is simply not read. The sort is
  // deliberately outside this — searching must not reorder rows.
  const [pageState, setPageState] = useState({
    forToken: resetToken,
    page: 1,
  });
  const page = pageState.forToken === resetToken ? pageState.page : 1;

  const [recordsPerPage, setRecordsPerPage] = useState(
    RECORDS_PER_PAGE_OPTIONS[0],
  );
  // The view and the sort are remembered for every catalogue, in one browser
  // key. The first render is the server's too, and the server has no browser
  // storage: seeding them from it in a `useState` initialiser would make the
  // browser's first render disagree with the server's. They start from the
  // defaults and take the stored preference in the effect below, after mount.
  const [view, setView] = useState<ArtworksView>(
    DEFAULT_USER_SETTINGS.artworksView,
  );
  const [sort, setSort] = useState<SortState>(
    fromArtworksSort(DEFAULT_USER_SETTINGS.artworksSort),
  );

  // Apply what this browser remembered, once it exists. Reading in an effect
  // is what keeps the first paint identical on both sides. Each updater keeps
  // the current value when the stored one already equals it, so a first visit
  // changes nothing and does not re-render. A storage read that throws has
  // already degraded to the defaults inside `readUserSettings`.
  //
  // The compiler's `set-state-in-effect` rule exists to catch derived state and
  // pretend subscriptions. This is neither: a preference is deliberately not a
  // store to subscribe to (`userSettings.ts`), so the read is one-off, and
  // `useSyncExternalStore` would re-read browser storage on every render for a
  // value that cannot change until this user changes it.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const settings = readUserSettings();
    setView((current) =>
      current === settings.artworksView ? current : settings.artworksView,
    );
    setSort((current) =>
      toArtworksSort(current) === settings.artworksSort
        ? current
        : fromArtworksSort(settings.artworksSort),
    );
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Both controls write through here: the Grid's select, and the Table's
  // headers. Persisting at the one write point is what keeps the two from
  // silently disagreeing — there is no path that reorders one view only.
  const changeSort = (next: SortState) => {
    setSort(next);
    writeArtworksSort(toArtworksSort(next));
    // A new order rarely leaves the current offset in range, and landing on
    // an empty page reads as a bug.
    setPageState({ forToken: resetToken, page: 1 });
  };

  const changeView = (next: ArtworksView) => {
    setView(next);
    writeArtworksView(next);
  };
  // Selected rows are held as ids, not as record objects: a refetch after a
  // delete replaces every object, and a selection keyed by identity would then
  // silently empty itself. Keyed by the transition for the same reason as the
  // page.
  const [selection, setSelection] = useState({
    forToken: resetToken,
    ids: [] as string[],
  });
  const selectedIds = useMemo(
    () => (selection.forToken === resetToken ? selection.ids : []),
    [selection, resetToken],
  );

  // Every checked set the views report goes through the one fold: ids stay in
  // the order they were checked, not in whatever order the view happened to
  // list them. The Grid appends on click; the Table's rows are drawn in
  // catalogue order, so a report from it is not a check order by itself. This
  // is what makes **Add to selection** append in the checked order from both.
  const changeSelection = (ids: string[]) =>
    setSelection({ forToken: resetToken, ids: checkedOrder(selectedIds, ids) });

  // Add to selection's modal. The parent owns `opened` so the toolbar's button
  // and the dialog cannot disagree, and the id it writes to lives in the modal.
  const [addToSelectionOpen, setAddToSelectionOpen] = useState(false);

  const sortedArtworks = useMemo(
    () => sortArtworks(artworks, sort),
    [artworks, sort],
  );
  const selectedRecords = useMemo(
    () => sortedArtworks.filter((artwork) => selectedIds.includes(artwork.id)),
    [sortedArtworks, selectedIds],
  );

  // Clamp the rendered page to the row count without a setState-in-effect
  // (flagged by the react-hooks rule): after a delete the list shows the
  // highest valid page until the user pages manually.
  const pageCount = Math.max(
    1,
    Math.ceil(sortedArtworks.length / recordsPerPage),
  );
  const effectivePage = Math.min(page, pageCount);
  const pageRecords = useMemo(
    () =>
      sortedArtworks.slice(
        (effectivePage - 1) * recordsPerPage,
        effectivePage * recordsPerPage,
      ),
    [sortedArtworks, effectivePage, recordsPerPage],
  );

  // The page's own ids and whether they are all picked: both the Select all
  // button above and its label read this, so the two cannot disagree.
  const pageIds = useMemo(
    () => pageRecords.map((record) => record.id),
    [pageRecords],
  );
  const pageFullySelected =
    pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));

  // Asks for confirmation, then runs the delete. The modals manager closes the
  // dialog the moment Confirm is clicked and does not await whatever onConfirm
  // returns, so the pending state and the close are driven by hand here:
  // `closeOnConfirm: false` keeps the dialog up while the batch is in flight,
  // and both buttons are disabled for the duration so the write cannot be
  // triggered twice or abandoned half-committed.
  const confirmDelete = (ids: string[], label: string) => {
    modals.openConfirmModal({
      modalId: DELETE_MODAL_ID,
      title: "Delete artwork?",
      centered: true,
      closeOnConfirm: false,
      children: (
        <Text size="sm">
          {label} will be removed from this catalogue and from the public page.
          The record is kept — this is a soft delete, so you can restore it from
          the catalogue's Deleted view.
        </Text>
      ),
      labels: { confirm: "Delete", cancel: "Cancel" },
      confirmProps: { color: "red" },
      // No onCancel handler on purpose: cancelling must leave the row
      // selection alone, or a misclick on "Delete selected" costs the user
      // their whole selection for nothing.
      onConfirm: () => {
        modals.updateModal({
          modalId: DELETE_MODAL_ID,
          children: <Text size="sm">Deleting…</Text>,
          cancelProps: { disabled: true },
          confirmProps: { color: "red", loading: true },
          closeOnClickOutside: false,
          closeOnEscape: false,
        });
        void artworkService
          .softDeleteArtworks(parseId(catalogueParam), ids)
          .then(async () => {
            setSelection({ forToken: resetToken, ids: [] });
            modals.close(DELETE_MODAL_ID);
            await onDeleted();
            notifications.show({
              color: "green",
              title: "Deleted",
              message:
                ids.length === 1
                  ? "The artwork was removed. You can restore it from the Deleted view."
                  : `${ids.length} artworks were removed. You can restore them from the Deleted view.`,
            });
          })
          .catch((error: unknown) => {
            // Leave the dialog open so the delete can be retried, and say why
            // it failed instead of closing on a silent no-op.
            console.error("Error deleting artworks:", error);
            modals.updateModal({
              modalId: DELETE_MODAL_ID,
              children: (
                <Alert color="red" title="Could not delete">
                  Nothing was deleted. Check your connection and try again.
                </Alert>
              ),
              cancelProps: {},
              confirmProps: { color: "red" },
              closeOnClickOutside: true,
              closeOnEscape: true,
            });
          });
      },
    });
  };

  // The table and the grid share one delete flow, so a row's or a card's Delete
  // names the work it deletes and the parent owns the dialog — including which
  // transition the cleared selection belongs to. A plain function: it closes
  // over the render's transition token and catalogue param, and nothing on
  // the views is memoised on it (the Table's `columns` memo is rebuilt when it
  // changes, which is deliberate — its rows must name the current catalogue).
  const confirmDeleteArtwork = (artwork: Artwork) =>
    confirmDelete([artwork.id], `"${artwork.title}"`);

  const countLabel = searchActive
    ? `Found ${artworks.length} artwork${artworks.length === 1 ? "" : "s"}`
    : `${artworks.length} artwork${artworks.length === 1 ? "" : "s"}`;

  // A completed search that matched nothing is its own answer, not an empty
  // catalogue; while the first read is still running neither is known, so
  // the list keeps its searching empty state.
  const noResults =
    listSettled &&
    searchActive &&
    !fetching &&
    artworks.length === 0 &&
    !searchError;
  // With no rows behind a failure there is nothing to keep, so the Alert
  // takes the list's place rather than sitting above an empty shell.
  const searchFailedWithoutRows = searchError !== null && artworks.length === 0;
  // Before the first read answers, "no works" is not known: the page is
  // loading. Only the answer afterwards may claim the catalogue is empty —
  // and that answer carries the way to put something in it. Under a search
  // neither applies: the no-results panel owns that case.
  const emptyLabel = !listSettled
    ? searchActive
      ? "Searching…"
      : "Loading artworks…"
    : "Searching…";

  const emptyState =
    listSettled && !searchActive ? (
      <Stack align="center" gap="sm">
        <Text>No artworks in this catalogue yet.</Text>
        <Group justify="center" gap="sm">
          <Button
            component={Link}
            to={`/manage/catalogue/${catalogueParam}/artwork/add`}
            leftSection={<IconFilePlus size={16} />}
          >
            Add your first artwork
          </Button>
          {/* The import already has a home in Settings → Data; the empty
              catalogue is the moment it saves the most typing, so both ways
              to the first work sit together. Neither label repeats the
              header's "Add artwork" or the settings page's "Import". */}
          <Button
            component={Link}
            variant="default"
            to={`/manage/catalogue/${catalogueParam}/import/csv`}
          >
            Import from CSV
          </Button>
          <Button
            component={Link}
            variant="default"
            to={`/manage/catalogue/${catalogueParam}/import/pdf`}
          >
            Import from PDF
          </Button>
        </Group>
      </Stack>
    ) : (
      <Text>{emptyLabel}</Text>
    );

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Group gap="xs" wrap="wrap">
          {listSettled ? (
            <Text size="sm" c="dimmed">
              {countLabel}
              {selectedIds.length > 0
                ? ` — ${selectedIds.length} selected`
                : ""}
            </Text>
          ) : null}
          {fetching && artworks.length > 0 ? (
            <Text size="sm" c="dimmed">
              Updating results…
            </Text>
          ) : null}
          {selectedIds.length > 0 ? (
            <Button
              color="red"
              variant="light"
              size="compact-sm"
              leftSection={<IconTrash size={16} />}
              onClick={() =>
                confirmDelete(
                  selectedIds,
                  `${selectedIds.length} artwork${selectedIds.length === 1 ? "" : "s"}`,
                )
              }
            >
              Delete selected
            </Button>
          ) : null}
          {selectedIds.length > 0 ? (
            <Button
              variant="light"
              size="compact-sm"
              leftSection={<IconLibraryPlus size={16} />}
              onClick={() => setAddToSelectionOpen(true)}
            >
              Add to selection
            </Button>
          ) : null}
        </Group>
        <Group gap="sm" wrap="wrap">
          {/*
            The Grid has no sortable headers and no header checkbox, so the
            four orders and the page-wide select get controls here. They read
            and write the list's single sort and selection — the same ones the
            Table's headers write — which is what keeps the two views from
            silently disagreeing when the collector toggles. In the Table both
            disappear: its header carries the sort and its checkbox the page.
          */}
          {view === "grid" ? (
            <>
              <Select
                aria-label="Sort"
                data={SORT_OPTIONS}
                value={toArtworksSort(sort)}
                onChange={(value) => {
                  if (value !== null) changeSort(fromArtworksSort(value));
                }}
                w={180}
                size="xs"
                allowDeselect={false}
                comboboxProps={{ withinPortal: true }}
              />
              {/*
                A button has no checkbox state to invert, so it says what it
                will do: Select all covers this page, and once it does the
                same button becomes Clear selection and removes exactly this
                page's ids. Hidden when the page has no cards, because there
                is nothing on the page to select. Picks made on other pages
                survive either direction.
              */}
              {pageRecords.length > 0 ? (
                <Button
                  size="compact-sm"
                  variant="default"
                  // The page's own ids, not the catalogue's: one click must
                  // not arm a delete of works the collector has not seen.
                  // "Every card selected" is a subset test, so a partial page
                  // still reads as Select all, and Clear selection removes
                  // exactly the page's ids.
                  onClick={() =>
                    changeSelection(
                      pageFullySelected
                        ? selectedIds.filter((id) => !pageIds.includes(id))
                        : [...selectedIds, ...pageIds],
                    )
                  }
                >
                  {pageFullySelected ? "Clear selection" : "Select all"}
                </Button>
              ) : null}
            </>
          ) : null}
          <ViewToggle
            value={view}
            onChange={changeView}
            name="Artworks manage view"
            segments={ARTWORKS_VIEW_SEGMENTS}
          />
        </Group>
      </Group>

      {searchError ? (
        <Alert color="red" title="Could not load artworks">
          <Group justify="space-between" wrap="wrap" gap="sm">
            <Text size="sm">{searchError}</Text>
            {onRetry ? (
              <Button size="compact-sm" variant="default" onClick={onRetry}>
                Retry
              </Button>
            ) : null}
          </Group>
        </Alert>
      ) : null}

      {noResults ? (
        <Paper p="xl" ta="center">
          <Text>No artworks match “{queryKey}”.</Text>
          <Button mt="md" variant="default" onClick={onClearSearch}>
            Clear search
          </Button>
        </Paper>
      ) : null}

      {searchFailedWithoutRows || noResults ? null : view === "grid" ? (
        <ArtworksGrid
          records={pageRecords}
          selectedIds={selectedIds}
          onSelectionChange={changeSelection}
          catalogueParam={catalogueParam}
          searchQuery={searchQuery}
          showAvailability={showAvailability}
          onConfirmDeleteArtwork={confirmDeleteArtwork}
          fetching={fetching}
          emptyState={emptyState}
          page={effectivePage}
          onPageChange={(next) =>
            setPageState({ forToken: resetToken, page: next })
          }
          totalRecords={sortedArtworks.length}
          recordsPerPage={recordsPerPage}
          onRecordsPerPageChange={setRecordsPerPage}
        />
      ) : (
        <ArtworksTable
          records={pageRecords}
          selectedRecords={selectedRecords}
          onSelectionChange={changeSelection}
          sort={sort}
          onSortChange={changeSort}
          page={effectivePage}
          onPageChange={(next) =>
            setPageState({ forToken: resetToken, page: next })
          }
          totalRecords={sortedArtworks.length}
          recordsPerPage={recordsPerPage}
          onRecordsPerPageChange={setRecordsPerPage}
          catalogueParam={catalogueParam}
          searchQuery={searchQuery}
          showAvailability={showAvailability}
          onConfirmDeleteArtwork={confirmDeleteArtwork}
          fetching={fetching}
          emptyState={emptyState}
        />
      )}
      <AddToSelectionModal
        opened={addToSelectionOpen}
        onClose={() => setAddToSelectionOpen(false)}
        catalogueId={parseId(catalogueParam)}
        artworkIds={selectedIds}
      />
    </Stack>
  );
};

export default ArtworksList;
