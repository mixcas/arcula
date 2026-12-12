import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  CloseButton,
  Group,
  Pagination,
  Paper,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import {
  IconBorderAll,
  IconLayoutGrid,
  IconTrash,
  IconZoom,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import {
  MAX_SEARCH_QUERY_LENGTH,
  parseId,
  selectionSlug,
  type Catalogue,
  type SelectionPageRow,
} from "@arcula/shared";
import ViewToggle from "@/components/manage/ViewToggle";
import type { ViewToggleSegment } from "@/components/manage/ViewToggle";
import CardGrid from "@/components/manage/layout/CardGrid";
import EmptyListPanel from "@/components/manage/catalogue/EmptyListPanel";
import SelectionCard from "@/components/manage/catalogue/SelectionCard";
import SelectionVisibilityBadge from "@/components/manage/catalogue/SelectionVisibilityBadge";
import { checkedOrder } from "@/components/manage/catalogue/curationOrder";
import { RECORDS_PER_PAGE_OPTIONS } from "@/components/manage/catalogue/artworksSort";
import {
  fromSelectionsSort,
  SELECTIONS_SORT_OPTIONS,
  sortSelections,
  toSelectionsSort,
  type SelectionsSortState,
} from "@/components/manage/catalogue/selectionsSort";
import { relativeTime } from "@/utils/relativeTime";
import { selectionService } from "@/services/selectionService";
import { ApiRequestError } from "@/services/api";
import {
  DEFAULT_USER_SETTINGS,
  readUserSettings,
  writeSelectionsSort,
  writeSelectionsView,
  type SelectionsView,
} from "@/userSettings";

/** One dialog for a row's delete and a bulk delete, as the table always had. */
const DELETE_MODAL_ID = "delete-selection-row";

// The shared toggle's two segments for this surface.
const SELECTIONS_VIEW_SEGMENTS: readonly [
  ViewToggleSegment<SelectionsView>,
  ViewToggleSegment<SelectionsView>,
] = [
  { value: "table", label: "Table", icon: IconBorderAll },
  { value: "grid", label: "Grid", icon: IconLayoutGrid },
];

const artworksWord = (count: number): string =>
  count === 1 ? "1 artwork" : `${count} artworks`;

const selectionsWord = (count: number): string =>
  count === 1 ? "1 selection" : `${count} selections`;

// One dialog, two ways in (one card/row or a checked set): both hold it open
// while the write is in flight, so the confirm cannot be fired twice or
// abandoned half-committed, and both replace the copy with the reason on
// failure.
const showDeleting = () =>
  modals.updateModal({
    modalId: DELETE_MODAL_ID,
    children: <Text size="sm">Deleting…</Text>,
    cancelProps: { disabled: true },
    confirmProps: { color: "red", loading: true },
    closeOnClickOutside: false,
    closeOnEscape: false,
  });

const showDeleteFailure = (message: string) =>
  modals.updateModal({
    modalId: DELETE_MODAL_ID,
    children: (
      <Alert color="red" title="Could not delete">
        {message}
      </Alert>
    ),
    cancelProps: {},
    confirmProps: { color: "red" },
    closeOnClickOutside: true,
    closeOnEscape: true,
  });

// The server's reason is useful, but never in place of what survived and what
// to do next. The fallback is a correctness floor, not decoration.
const deleteFailureMessage = (err: unknown, fallback: string): string =>
  err instanceof ApiRequestError ? `${err.message} ${fallback}` : fallback;

interface SelectionsListProps {
  /** The source Catalogue, for the card panel's kind shade. */
  catalogue: Catalogue;
  /** The "{slug}-{id}" catalogue param, reused verbatim in the links. */
  catalogueParam: string;
  /** The catalogue's live Selections, as the page read them. */
  selections: SelectionPageRow[];
  /** The committed search, from the address; "" means no search. */
  searchQuery?: string;
  /** The input's value: the draft while it is being typed, else the query. */
  searchValue?: string;
  /** Why a query was refused before it was sent, if it was. */
  searchInputError?: string | null;
  /** A keystroke: the page debounces and commits it to the address. */
  onSearchChange?: (text: string) => void;
  /** Clear the input, the address and any debounce waiting to commit. */
  onClearSearch?: () => void;
  /** A list read is in flight; the previous rows stay on screen. */
  fetching?: boolean;
  /** False until the first list read has answered, success or failure. */
  listSettled?: boolean;
  /** The list read failed; the rows already read stay. */
  searchError?: string | null;
  /** Ask for the current query's list again, after a failure. */
  onRetry?: () => void;
  /** Re-read the list after a successful delete. The page owns the copy. */
  onReload: () => Promise<void> | void;
}

/**
 * The Selections list: both presentations of the same list, and the state they
 * share.
 *
 * It owns the view, the ticked ids, the single and bulk delete dialogs, the
 * count line and the page-scoped Select all. The page above it owns the
 * Catalogue and list loads and the create form, so a refetch after a delete is
 * still the server's answer rather than a local splice.
 *
 * Five things are not obvious from the markup:
 *
 * - **The Grid and the Table share one selection.** A tick is an id in one
 *   list, so a card's checkbox and the table's row checkbox cannot disagree,
 *   and Select all in the Grid is the same selection as the table's header
 *   checkbox.
 * - **Select all is page-scoped.** It reads and removes exactly the ids on the
 *   page being shown, so one click never arms a delete of Selections the
 *   member has not seen.
 * - **Sorting happens over the whole filtered set.** The page is sliced from
 *   the sorted result; the sort control sits in the toolbar in both layouts
 *   because the Table deliberately has no sortable headers.
 * - **The view and the sort are remembered.** They start from the defaults
 *   (Grid, Name A–Z) so the server and first client frame agree, then read
 *   stored settings on mount. Switching the view touches nothing else; a sort
 *   change returns to page 1 and keeps the ticks; a page change keeps both.
 * - **Ticked ids are keyed by a query-transition token.** A committed search
 *   bumps the token, so a checked set from the old result is no longer read —
 *   and A→B→A counts as two transitions rather than a return to A's ticks.
 *   The page is keyed by the same token, so a query also returns to page 1.
 */
const SelectionsList: React.FC<SelectionsListProps> = ({
  catalogue,
  catalogueParam,
  selections,
  searchQuery = "",
  searchValue = "",
  searchInputError = null,
  onSearchChange,
  onClearSearch,
  fetching = false,
  listSettled = true,
  searchError = null,
  onRetry,
  onReload,
}) => {
  const catalogueId = parseId(catalogueParam);
  const queryKey = searchQuery.trim();
  const searchActive = queryKey !== "";

  // A committed query is a fresh view: the token below is bumped on every
  // transition, so the ticks of the previous result are no longer read.
  const [queryTransition, setQueryTransition] = useState({
    query: queryKey,
    token: 0,
  });
  let resetToken = queryTransition.token;
  if (queryTransition.query !== queryKey) {
    resetToken += 1;
    setQueryTransition({ query: queryKey, token: resetToken });
  }

  const [view, setView] = useState<SelectionsView>(
    DEFAULT_USER_SETTINGS.selectionsView,
  );
  const [sort, setSort] = useState<SelectionsSortState>(
    fromSelectionsSort(DEFAULT_USER_SETTINGS.selectionsSort),
  );

  // Page and per-page are this visit's: the page starts at 1 and the size at
  // the first offered option, so neither is remembered. The page is keyed by
  // the query transition, as the ticked ids are.
  const [pageState, setPageState] = useState({
    forToken: resetToken,
    page: 1,
  });
  const page = pageState.forToken === resetToken ? pageState.page : 1;
  const [recordsPerPage, setRecordsPerPage] = useState(
    RECORDS_PER_PAGE_OPTIONS[0],
  );

  // Read the remembered view and sort once, after mount: reading storage during
  // render would make the browser's first frame disagree with the server's.
  // The updaters keep the current value when storage already equals it.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const settings = readUserSettings();
    setView((current) =>
      current === settings.selectionsView ? current : settings.selectionsView,
    );
    setSort((current) =>
      toSelectionsSort(current) === settings.selectionsSort
        ? current
        : fromSelectionsSort(settings.selectionsSort),
    );
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const changeView = (next: SelectionsView) => {
    setView(next);
    writeSelectionsView(next);
  };

  // The one sort control is visible in both layouts, so persisting here is the
  // only write point. A new order rarely leaves the current offset in range,
  // and landing on an empty page reads as a bug; the ticked ids are deliberately
  // untouched — reordering is not a new view.
  const changeSort = (next: SelectionsSortState) => {
    setSort(next);
    writeSelectionsSort(toSelectionsSort(next));
    setPageState({ forToken: resetToken, page: 1 });
  };

  // Ticks are ids, not rows: a refetch replaces every row object. They are
  // keyed by the query transition, as the artworks list's are.
  const [selectionState, setSelectionState] = useState({
    forToken: resetToken,
    ids: [] as string[],
  });
  const selectedIds = useMemo(() => {
    const ids =
      selectionState.forToken === resetToken ? selectionState.ids : [];
    // A row deleted by its own action, or elsewhere, cannot stay checked.
    return ids.filter((id) => selections.some((row) => row.id === id));
  }, [selectionState, resetToken, selections]);

  // Every checked set both views report goes through the one fold: ids keep
  // the order they were checked, not the order the view happened to list them.
  const changeSelection = (ids: string[]) =>
    setSelectionState({
      forToken: resetToken,
      ids: checkedOrder(selectedIds, ids),
    });

  // The whole list is sorted once, then sliced: sorting the visible page would
  // reorder one page and leave the rest in a nonsense order. The page is
  // clamped to the row count without a setState-in-effect, so a delete that
  // shortens the list shows the highest valid page until the member pages by
  // hand.
  const sortedSelections = useMemo(
    () => sortSelections(selections, sort),
    [selections, sort],
  );
  const pageCount = Math.max(
    1,
    Math.ceil(sortedSelections.length / recordsPerPage),
  );
  const effectivePage = Math.min(page, pageCount);
  const pageRecords = useMemo(
    () =>
      sortedSelections.slice(
        (effectivePage - 1) * recordsPerPage,
        effectivePage * recordsPerPage,
      ),
    [sortedSelections, effectivePage, recordsPerPage],
  );
  const pageIds = useMemo(
    () => pageRecords.map((record) => record.id),
    [pageRecords],
  );
  const pageFullySelected =
    pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));

  const selectedRecords = useMemo(
    () =>
      sortedSelections.filter((selection) =>
        selectedIds.includes(selection.id),
      ),
    [sortedSelections, selectedIds],
  );

  // As on the artworks list, a row/card that silently closes and then fails
  // leaves the member unsure whether the Selection is gone. No onCancel —
  // cancelling must not change the list or the ticks.
  const confirmDelete = useCallback(
    (selection: SelectionPageRow) => {
      modals.openConfirmModal({
        modalId: DELETE_MODAL_ID,
        title: `Delete “${selection.name}”?`,
        centered: true,
        closeOnConfirm: false,
        children: (
          <Text size="sm">
            The selection will be removed and its address will stop working. Its
            artworks, their photos and the catalogue are untouched.
          </Text>
        ),
        labels: { confirm: "Delete", cancel: "Cancel" },
        confirmProps: { color: "red" },
        onConfirm: () => {
          showDeleting();
          void (async () => {
            try {
              await selectionService.remove(catalogueId, selection.id);
              // A failed refresh is not a failed delete: the row is gone even
              // if the list cannot be read back. The page reports that.
              await onReload();
              modals.close(DELETE_MODAL_ID);
              notifications.show({
                color: "green",
                title: "Selection deleted",
                message: `“${selection.name}” was removed. Its artworks and photos are untouched.`,
              });
            } catch (err) {
              console.error("Error deleting the selection:", err);
              showDeleteFailure(
                deleteFailureMessage(
                  err,
                  "Nothing was deleted. Check your connection and try again.",
                ),
              );
            }
          })();
        },
      });
    },
    [catalogueId, onReload],
  );

  const confirmDeleteMany = useCallback(() => {
    const ids = selectedIds;
    if (ids.length === 0) return;
    const count = ids.length;
    modals.openConfirmModal({
      modalId: DELETE_MODAL_ID,
      title: `Delete ${selectionsWord(count)}?`,
      centered: true,
      closeOnConfirm: false,
      children: (
        <Text size="sm">
          The selections will be removed and their addresses will stop working.
          Their artworks, their photos and the catalogue are untouched.
        </Text>
      ),
      labels: { confirm: "Delete", cancel: "Cancel" },
      confirmProps: { color: "red" },
      onConfirm: () => {
        showDeleting();
        void (async () => {
          try {
            // There is no batch route: the single DELETE is the one the server
            // owns. A refetch afterwards, not the resolved calls, says which
            // rows are gone.
            await Promise.all(
              ids.map((id) => selectionService.remove(catalogueId, id)),
            );
            setSelectionState({ forToken: resetToken, ids: [] });
            await onReload();
            modals.close(DELETE_MODAL_ID);
            notifications.show({
              color: "green",
              title: count === 1 ? "Selection deleted" : "Selections deleted",
              message: `${selectionsWord(count)} ${
                count === 1 ? "was" : "were"
              } removed. Their artworks and photos are untouched.`,
            });
          } catch (err) {
            console.error("Error deleting the selections:", err);
            // We cannot name the ids that failed, so no tick can be trusted:
            // clear them all and let the refetch show what actually remains.
            setSelectionState({ forToken: resetToken, ids: [] });
            await onReload();
            showDeleteFailure(
              deleteFailureMessage(
                err,
                "Some selections could not be deleted. The rows left on screen are what remains — check your connection and try again.",
              ),
            );
          }
        })();
      },
    });
  }, [catalogueId, onReload, resetToken, selectedIds]);

  // The row action, not the name, is the link in the table: the same grammar
  // as the artworks table (data columns, one pinned action), which keeps the
  // Selection's name plain text a reader can select. A card makes the name the
  // link because the whole card is the target there.
  const columns = useMemo<DataTableColumn<SelectionPageRow>[]>(
    () => [
      {
        accessor: "name",
        title: "Name",
        render: (selection) => <Text>{selection.name}</Text>,
      },
      {
        accessor: "visibility",
        title: "Visibility",
        render: (selection) => (
          <SelectionVisibilityBadge
            isPublic={selection.isPublic}
            isPasswordProtected={selection.isPasswordProtected}
          />
        ),
      },
      {
        accessor: "workCount",
        title: "Artworks",
        render: (selection) => <Text>{artworksWord(selection.workCount)}</Text>,
      },
      {
        accessor: "updatedAt",
        title: "Last change",
        render: (selection) => <Text>{relativeTime(selection.updatedAt)}</Text>,
      },
      {
        accessor: "actions",
        title: "",
        width: 200,
        pinned: "right",
        sortable: false,
        render: (selection) => (
          <Group gap="xs" wrap="nowrap" justify="flex-end">
            <Button
              size="compact-xs"
              variant="default"
              component={Link}
              to={`/manage/catalogue/${catalogueParam}/selection/${selectionSlug(
                selection.name,
                selection.id,
              )}`}
              aria-label={`Open ${selection.name}`}
            >
              Open
            </Button>
            <Button
              size="compact-xs"
              color="red"
              variant="light"
              onClick={() => confirmDelete(selection)}
              aria-label={`Delete ${selection.name}`}
            >
              Delete
            </Button>
          </Group>
        ),
      },
    ],
    [catalogueParam, confirmDelete],
  );

  const countLabel = searchActive
    ? `Found ${selectionsWord(selections.length)}`
    : selectionsWord(selections.length);

  // A completed search that matched nothing is its own answer, not an empty
  // catalogue; while the first read is still running neither is known, so the
  // list keeps its searching state. With no rows behind a failure there is
  // nothing to keep, so the Alert takes the list's place.
  const noResults =
    listSettled &&
    searchActive &&
    !fetching &&
    selections.length === 0 &&
    searchError === null;
  const searchFailedWithoutRows =
    searchError !== null && selections.length === 0;
  // Before the first answer "no Selections" is not known: the list is loading,
  // and under a committed query it is searching.
  const emptyLabel = !listSettled
    ? searchActive
      ? "Searching…"
      : "Loading selections…"
    : "Searching…";

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Group gap="xs" wrap="wrap">
          {/* Before the first answer the count is not known, so the list says
              it is searching rather than claiming zero. */}
          {listSettled ? (
            <Text size="sm" c="dimmed">
              {countLabel}
              {selectedIds.length > 0
                ? ` — ${selectedIds.length} selected`
                : ""}
            </Text>
          ) : null}
          {fetching && selections.length > 0 ? (
            <Text size="sm" c="dimmed">
              Updating results…
            </Text>
          ) : null}
          {/* Appears only with a checked set, as on the artworks list: an
              always-present disabled bulk delete would be noise on a list that
              usually holds a handful of Selections. */}
          {selectedIds.length > 0 ? (
            <Button
              color="red"
              variant="light"
              size="compact-sm"
              leftSection={<IconTrash size={16} />}
              onClick={confirmDeleteMany}
            >
              Delete selected ({selectedIds.length})
            </Button>
          ) : null}
        </Group>

        <Group gap="sm" wrap="wrap">
          {/* The search is the list's own condition on the server, committed to
              the address by the page after a pause. It comes first, then the
              sort and the toggle, so a keyboard reader meets the controls in
              the order they are presented. */}
          <TextInput
            value={searchValue}
            onChange={(event) => onSearchChange?.(event.currentTarget.value)}
            placeholder="Search"
            aria-label="Search selections"
            leftSection={<IconZoom size={16} />}
            rightSection={
              searchValue.length > 0 || searchActive ? (
                <CloseButton
                  aria-label="Clear search"
                  onClick={onClearSearch}
                />
              ) : null
            }
            rightSectionPointerEvents="all"
            maxLength={MAX_SEARCH_QUERY_LENGTH}
            error={searchInputError}
            w={{ base: "100%", sm: 240 }}
          />
          {/* One sort control for both layouts: the Table has no sortable
              headers, so this select is the only place the order changes — and
              it reads and writes the single shared sort, so toggling the view
              cannot make the two disagree. */}
          <Select
            aria-label="Sort"
            data={SELECTIONS_SORT_OPTIONS}
            value={toSelectionsSort(sort)}
            onChange={(value) => {
              if (value !== null) {
                changeSort(fromSelectionsSort(value));
              }
            }}
            w={180}
            size="xs"
            allowDeselect={false}
            comboboxProps={{ withinPortal: true }}
          />
          {/* The Grid has no header checkbox, so Select all lives here. It is
              page-scoped and flips to Clear selection exactly as the artworks
              grid's control does. */}
          {view === "grid" && pageRecords.length > 0 ? (
            <Button
              size="compact-sm"
              variant="default"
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
          <ViewToggle
            value={view}
            onChange={changeView}
            name="Selections manage view"
            segments={SELECTIONS_VIEW_SEGMENTS}
          />
        </Group>
      </Group>

      {searchError ? (
        <Alert
          color="red"
          title={
            searchActive
              ? "Could not search selections"
              : "Could not load selections"
          }
        >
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
          <Text>No selections match “{queryKey}”.</Text>
          <Button mt="md" variant="default" onClick={onClearSearch}>
            Clear search
          </Button>
        </Paper>
      ) : null}

      {searchFailedWithoutRows || noResults ? null : selections.length === 0 ? (
        <EmptyListPanel>
          <Text>{emptyLabel}</Text>
        </EmptyListPanel>
      ) : view === "grid" ? (
        <Stack gap="md">
          <CardGrid busy={fetching}>
            {pageRecords.map((selection) => (
              <SelectionCard
                key={selection.id}
                selection={selection}
                catalogueKind={catalogue.kind}
                catalogueParam={catalogueParam}
                selected={selectedIds.includes(selection.id)}
                onSelectedChange={(selected) =>
                  changeSelection(
                    selected
                      ? [...new Set([...selectedIds, selection.id])]
                      : selectedIds.filter((id) => id !== selection.id),
                  )
                }
                onConfirmDelete={confirmDelete}
              />
            ))}
          </CardGrid>

          {/* The Grid's footer, where the Table's datatable footer holds the
              same two facts: the page size on the left, the pager on the
              right. The per-page control stays on a one-page list; only the
              pager is meaningless there. */}
          <Group justify="space-between" align="center" wrap="wrap" gap="sm">
            <Group gap="xs" align="center">
              <Text size="sm" c="dimmed">
                Selections per page
              </Text>
              <Select
                aria-label="Selections per page"
                data={RECORDS_PER_PAGE_OPTIONS.map((option) => ({
                  value: String(option),
                  label: String(option),
                }))}
                value={String(recordsPerPage)}
                onChange={(value) => {
                  if (value !== null) setRecordsPerPage(Number(value));
                }}
                w={80}
                size="xs"
                allowDeselect={false}
                comboboxProps={{ withinPortal: true }}
              />
            </Group>
            {pageCount > 1 ? (
              <Pagination
                value={effectivePage}
                onChange={(next) =>
                  setPageState({ forToken: resetToken, page: next })
                }
                total={pageCount}
                withEdges
              />
            ) : null}
          </Group>
        </Stack>
      ) : (
        <DataTable<SelectionPageRow>
          idAccessor="id"
          records={pageRecords}
          columns={columns}
          selectedRecords={selectedRecords}
          onSelectedRecordsChange={(selected) =>
            changeSelection(selected.map((selection) => selection.id))
          }
          fetching={fetching}
          page={effectivePage}
          onPageChange={(next) =>
            setPageState({ forToken: resetToken, page: next })
          }
          totalRecords={sortedSelections.length}
          recordsPerPage={recordsPerPage}
          onRecordsPerPageChange={setRecordsPerPage}
          recordsPerPageOptions={RECORDS_PER_PAGE_OPTIONS}
          recordsPerPageLabel="Selections per page"
          // The datatable's own footer, with the pager left out on a one-page
          // list. The page-size control is the footer's other half and stays.
          renderPagination={({ state, Controls }) => (
            <>
              <Controls.Text />
              <Controls.PageSizeSelector />
              {state.totalPages > 1 ? <Controls.Pagination /> : null}
            </>
          )}
          withTableBorder
          highlightOnHover
          striped={false}
          minHeight={200}
        />
      )}
    </Stack>
  );
};

export default SelectionsList;
