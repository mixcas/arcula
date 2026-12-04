import React, { useCallback, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Group, Text } from "@mantine/core";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import {
  IconAlertTriangle,
  IconFileTypePdf,
  IconPhotoPlus,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import {
  IMPORT_FIELD_BY_KEY,
  MAX_ARTWORK_PHOTOS,
  type ImportFieldKey,
  type PdfFailedPageRange,
  type PdfScanRender,
} from "@arcula/shared";
import Progress from "@/components/Progress";
import EditableCell from "../../cells/EditableCell";
import {
  pdfPhotoGate,
  unassignedPhotos,
  type PdfPhotoMoveStatus,
  type PdfReviewPhoto,
  type PdfReviewRow,
} from "../pdfRowModel";
import { scanNotice } from "../pageRanges";
import PhotoCell from "../photos/PhotoCell";
import PhotoManagerModal from "../photos/PhotoManagerModal";
import CandidateTray from "../photos/CandidateTray";

// 25 first, so it is also the default: the same density and the same display-only
// pagination as the CSV review table.
const RECORDS_PER_PAGE_OPTIONS = [25, 50];

interface PdfReviewStepProps {
  rows: PdfReviewRow[];
  /** The fields this Catalogue records, in the form's order. */
  fields: ImportFieldKey[];
  selectedRowIds: Set<string>;
  onSelectionChange: (ids: Set<string>) => void;
  onEditCell: (rowId: string, field: ImportFieldKey, value: string) => void;
  onAddRow: () => void;
  onBack: () => void;
  onConfirm: () => void;
  /** Fields the PDF carried that this Catalogue does not record. */
  skippedFields: string[];
  /** Page ranges whose chunks failed; their works are absent, not broken. */
  failedPageRanges: PdfFailedPageRange[];
  /** The textless pages whose renders were staged and read as images. */
  scans: PdfScanRender[];
  /** Every assignable photo: candidates plus scans, by entry id. */
  photosById: Map<string, PdfReviewPhoto>;
  /**
   * Move one photo onto a row (or within it, at an index). The answer is
   * synchronous so the table can name a refusal before the next render.
   */
  onMovePhoto: (
    entryId: string,
    toRowId: string,
    atIndex?: number,
  ) => PdfPhotoMoveStatus;
  /** Take a photo off its row; the derived tray shows it again. */
  onRemovePhoto: (entryId: string) => void;
  onReorderPhoto: (rowId: string, fromIndex: number, toIndex: number) => void;
  /** Re-run only the chunks that failed, without another analysis quota. */
  onRetryFailedPages: () => void;
  /** True from the retry POST until the job is ready (or failed) again. */
  retrying: boolean;
  /** A retry's own failure, kept apart from the review's warnings. */
  retryError: string | null;
  /** Candidates the cap, or an unencodable one, left out. */
  droppedCandidateCount: number;
  /** True once `expiresAt` is in the past: Confirm and Retry must not run. */
  expired: boolean;
  /** Whether this session still holds the chosen File. */
  hasSourceFile: boolean;
  /** Open the local file, or adopt the one the hidden input returned. */
  onViewSource: (file?: File) => void;
}

/**
 * Stepper step 3: the extracted rows, editable cell by cell, with the
 * candidate photos beside them.
 *
 * The gate is the CSV review table's: every *selected* row must pass the same
 * `artworkSchema`, so fixing the cell or deselecting the row are the two ways
 * out. `possibleDuplicate` and failed page ranges are warnings, never blocks —
 * the member decides. Add row starts blocked like any row with no Title yet.
 *
 * The non-field Photos column shows the linker's assignments in order, the
 * first as primary. The manage list reorders, removes and moves them
 * move-only, and the derived tray holds every candidate and scan still
 * unassigned with a page filter. Two photo facts block Confirm because they
 * cannot be represented in a save: one entry id on two artworks, and more than
 * ten photos on one. A failed move past the cap is an action's refusal, not the
 * batch's.
 *
 * A scanned page's render is staged beside the candidates and named by its
 * page; the notice says those works were read as images so the member checks
 * them more closely. A failed chunk's banner names the unread ranges and
 * retries only those, refreshing the rows the server already merged.
 *
 * The source PDF button opens the File this tab still holds. After a refresh
 * the File is gone (it was never uploaded), so the button asks for it again
 * instead of pretending it still has it.
 */
const PdfReviewStep: React.FC<PdfReviewStepProps> = ({
  rows,
  fields,
  selectedRowIds,
  onSelectionChange,
  onEditCell,
  onAddRow,
  onBack,
  onConfirm,
  skippedFields,
  failedPageRanges,
  scans,
  photosById,
  onMovePhoto,
  onRemovePhoto,
  onReorderPhoto,
  onRetryFailedPages,
  retrying,
  retryError,
  droppedCandidateCount,
  expired,
  hasSourceFile,
  onViewSource,
}) => {
  const [page, setPage] = useState(1);
  const [recordsPerPage, setRecordsPerPage] = useState(
    RECORDS_PER_PAGE_OPTIONS[0],
  );
  const [trayOpen, setTrayOpen] = useState(false);
  const [managingRowId, setManagingRowId] = useState<string | null>(null);
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const sourceInputRef = useRef<HTMLInputElement>(null);

  const pageCountForTable = Math.max(
    1,
    Math.ceil(rows.length / recordsPerPage),
  );
  const effectivePage = Math.min(page, pageCountForTable);

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedRowIds.has(row.rowId)),
    [rows, selectedRowIds],
  );
  const blockedCount = selectedRows.filter(
    (row) => row.issues.length > 0,
  ).length;
  const duplicateCount = selectedRows.filter(
    (row) => row.possibleDuplicate === true,
  ).length;

  /** Every invalid cell in the selected rows, in row then field order. */
  const invalidCells = useMemo(() => {
    const rowIndexById = new Map(rows.map((row, index) => [row.rowId, index]));
    const cells: { rowId: string; field: ImportFieldKey; rowIndex: number }[] =
      [];
    for (const row of selectedRows) {
      const rowIndex = rowIndexById.get(row.rowId);
      if (rowIndex === undefined) continue;
      for (const issue of row.issues) {
        // A field the Catalogue does not record has no cell to focus.
        if (fields.includes(issue.field)) {
          cells.push({ rowId: row.rowId, field: issue.field, rowIndex });
        }
      }
    }
    return cells;
  }, [fields, rows, selectedRows]);
  const fixCursorRef = useRef(0);

  /**
   * Move the table to the next invalid cell and focus its input. A member can
   * keep pressing the red Fix button to walk every failing row/column without
   * hunting through pages of a large import.
   */
  const jumpToInvalid = useCallback(() => {
    if (invalidCells.length === 0) return;
    const target = invalidCells[fixCursorRef.current % invalidCells.length];
    fixCursorRef.current = (fixCursorRef.current + 1) % invalidCells.length;
    setPage(Math.floor(target.rowIndex / recordsPerPage) + 1);
    window.setTimeout(() => {
      const selector = `[data-row-id="${target.rowId}"][data-field="${target.field}"]`;
      const input = document.querySelector<HTMLElement>(
        `${selector} input, ${selector} textarea`,
      );
      input?.focus();
      input?.scrollIntoView?.({ block: "center" });
    }, 0);
  }, [invalidCells, recordsPerPage]);

  const photoGate = useMemo(() => pdfPhotoGate(selectedRows), [selectedRows]);
  const photoBlocked =
    photoGate.duplicateEntryIds.length > 0 ||
    photoGate.overCapRowIds.length > 0;
  const confirmDisabled =
    selectedRows.length === 0 || blockedCount > 0 || photoBlocked;

  const tray = useMemo(
    () => unassignedPhotos(photosById, rows),
    [photosById, rows],
  );
  const scanPages = useMemo(
    () => scans.map((scan) => scan.page).sort((left, right) => left - right),
    [scans],
  );
  // A row is named by the work when it has one. The table position is only a
  // fallback for an untitled row, where "Row 2" is the one handle the member
  // has; "Untitled" could be any of several rows.
  const rowLabels = useMemo(
    () =>
      new Map(
        rows.map((row, index) => [
          row.rowId,
          row.values.title.trim() || `Row ${index + 1}`,
        ]),
      ),
    [rows],
  );
  const managingRow = rows.find((row) => row.rowId === managingRowId) ?? null;

  /**
   * A move either happens or is refused; the refusal names the fact (the cap)
   * and never leaves a half-applied state, because the page computes the whole
   * next row set in one step.
   */
  const movePhoto = useCallback(
    (entryId: string, toRowId: string, atIndex?: number): void => {
      const status = onMovePhoto(entryId, toRowId, atIndex);
      if (status === "full") {
        setPhotoNotice(
          `That artwork already has ${MAX_ARTWORK_PHOTOS} photos. Remove one before moving another there.`,
        );
        return;
      }
      if (status === "missing") {
        setPhotoNotice("That photo is no longer available. Nothing changed.");
        return;
      }
      setPhotoNotice(null);
    },
    [onMovePhoto],
  );

  const columns = useMemo<DataTableColumn<PdfReviewRow>[]>(() => {
    const photoColumn: DataTableColumn<PdfReviewRow> = {
      accessor: "photos",
      title: "Photos",
      sortable: false,
      // Three 32px thumbnails, their 2px gaps and the +N badge fit in 150; the
      // count/Manage row sits below. The old 200 left a visible gutter.
      width: 150,
      render: (row) => (
        <PhotoCell
          rowId={row.rowId}
          photos={row.photos}
          photosById={photosById}
          rowLabel={rowLabels.get(row.rowId) ?? "this artwork"}
          onManage={() => setManagingRowId(row.rowId)}
          onReorder={(from, to) => onReorderPhoto(row.rowId, from, to)}
          onMoveHere={(entryId) => movePhoto(entryId, row.rowId)}
        />
      ),
    };

    const fieldColumns = fields.map((field) => {
      const meta = IMPORT_FIELD_BY_KEY[field];
      return {
        accessor: field,
        title: meta.label,
        toggleable: fields.length > 6,
        width: field === "notes" ? 280 : undefined,
        render: (row: PdfReviewRow) => {
          const fieldIssue = row.issues.find((issue) => issue.field === field);
          return (
            <Group
              gap={4}
              wrap="nowrap"
              align="flex-start"
              w="100%"
              data-field={field}
              data-row-id={row.rowId}
            >
              <EditableCell
                value={row.values[field] ?? ""}
                multiline={meta.kind === "multiline"}
                alwaysEditing
                label={meta.label}
                errorMessage={fieldIssue?.message}
                onCommit={(value) => onEditCell(row.rowId, field, value)}
              />
              {field === "title" && row.possibleDuplicate === true ? (
                <Badge color="yellow" variant="light" size="xs">
                  possible duplicate
                </Badge>
              ) : null}
            </Group>
          );
        },
      };
    });

    return [photoColumn, ...fieldColumns];
  }, [fields, onEditCell, photosById, rowLabels, onReorderPhoto, movePhoto]);

  const pageRecords = useMemo(
    () =>
      rows.slice(
        (effectivePage - 1) * recordsPerPage,
        effectivePage * recordsPerPage,
      ),
    [rows, effectivePage, recordsPerPage],
  );

  const skippedLabels = skippedFields.map(
    (field) => IMPORT_FIELD_BY_KEY[field as ImportFieldKey]?.label ?? field,
  );

  return (
    <>
      <Alert
        color={confirmDisabled ? "yellow" : "green"}
        title={confirmDisabled ? "Some rows need attention" : "Ready to import"}
        mb="md"
      >
        <Text size="sm">
          {selectedRows.length} of {rows.length} row
          {rows.length === 1 ? "" : "s"} selected for import
          {blockedCount > 0 ? (
            <>
              {" "}
              — {blockedCount} {blockedCount === 1 ? "row has" : "rows have"} a
              problem. Fix the cell in place, or deselect the row, to unblock.
            </>
          ) : null}
        </Text>
        {duplicateCount > 0 ? (
          <Text size="sm" mt={4}>
            {duplicateCount} row{duplicateCount === 1 ? " may" : "s may"} repeat
            a work from a page boundary. Nothing is blocked — deselect a row if
            it is the same work twice.
          </Text>
        ) : null}
        {photoBlocked ? (
          <Text size="sm" mt={4}>
            {photoGate.duplicateEntryIds.length > 0
              ? "A photo is on more than one artwork. Each photo can belong to one artwork."
              : `An artwork can keep at most ${MAX_ARTWORK_PHOTOS} photos.`}
          </Text>
        ) : null}
      </Alert>

      {skippedFields.length > 0 ? (
        <Alert color="gray" mb="md" title="Some details were left out">
          <Text size="sm">
            {skippedLabels.join(", ")} — not recorded by this catalogue.
          </Text>
        </Alert>
      ) : null}

      {scanPages.length > 0 ? (
        <Alert color="blue" mb="md" title="Some pages were read as images">
          <Text size="sm">{scanNotice(scanPages)}</Text>
        </Alert>
      ) : null}

      {failedPageRanges.length > 0 ? (
        <Alert color="yellow" mb="md" title="Some pages could not be read">
          <Text size="sm">
            {failedPageRanges
              .map((range) =>
                range.fromPage === range.toPage
                  ? `Page ${range.fromPage}`
                  : `Pages ${range.fromPage}–${range.toPage}`,
              )
              .join(", ")}{" "}
            could not be read. Their works are missing from this list.
          </Text>
          <Button
            variant="default"
            size="compact-sm"
            mt="sm"
            leftSection={<IconRefresh size={16} />}
            onClick={onRetryFailedPages}
            disabled={retrying || expired}
            loading={retrying}
          >
            {retrying ? "Trying again…" : "Try failed pages again"}
          </Button>
          {retrying ? (
            <Progress
              value={50}
              animated
              mt="sm"
              aria-label="Trying the unread pages again"
            />
          ) : null}
          {retryError !== null ? (
            <Text size="sm" c="red" mt="xs">
              {retryError}
            </Text>
          ) : null}
        </Alert>
      ) : null}

      {droppedCandidateCount > 0 ? (
        <Alert
          color="yellow"
          mb="md"
          title="Some candidate photos were left out"
        >
          <Text size="sm">
            {droppedCandidateCount} candidate photo
            {droppedCandidateCount === 1 ? "" : "s"} were left out. An import
            keeps at most 300, largest first, and a photo that cannot be encoded
            is skipped.
          </Text>
        </Alert>
      ) : null}

      {photoNotice !== null ? (
        <Alert color="yellow" mb="md" title="Photo not moved">
          <Text size="sm">{photoNotice}</Text>
        </Alert>
      ) : null}

      <Group justify="space-between" align="center" mb="sm">
        <Group gap="xs">
          <Button
            variant="default"
            leftSection={<IconPlus size={16} />}
            onClick={() => {
              onAddRow();
              setPage(
                Math.max(1, Math.ceil((rows.length + 1) / recordsPerPage)),
              );
            }}
          >
            Add row
          </Button>
          <Button
            variant={tray.length > 0 ? "filled" : "default"}
            color={tray.length > 0 ? "orange" : undefined}
            leftSection={
              tray.length > 0 ? (
                <IconAlertTriangle size={16} />
              ) : (
                <IconPhotoPlus size={16} />
              )
            }
            onClick={() => setTrayOpen(true)}
          >
            Unassigned photos{tray.length > 0 ? ` (${tray.length})` : ""}
          </Button>
          <Button
            variant="default"
            leftSection={<IconFileTypePdf size={16} />}
            onClick={() => {
              if (hasSourceFile) {
                onViewSource();
                return;
              }
              sourceInputRef.current?.click();
            }}
          >
            View source PDF
          </Button>
          <input
            ref={sourceInputRef}
            type="file"
            accept=".pdf,application/pdf"
            hidden
            data-testid="pdf-source-input"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) onViewSource(file);
              event.currentTarget.value = "";
            }}
          />
        </Group>
        <Group gap="xs">
          <Text size="sm" c="dimmed">
            Legend:
          </Text>
          <Badge color="red" variant="light" size="sm">
            needs fixing
          </Badge>
          <Badge color="yellow" variant="light" size="sm">
            possible duplicate
          </Badge>
        </Group>
      </Group>

      <DataTable<PdfReviewRow>
        idAccessor="rowId"
        records={pageRecords}
        columns={columns}
        // Tighter cells: the default is 10px each side, and the 4px saved per
        // side goes to the field inputs, which flex to fill the cell.
        horizontalSpacing={6}
        // Versioned so a stored width from the old, wider Photos column does
        // not override the current column definition on the next visit.
        storeColumnsKey="artwork-pdf-import-fields-v2"
        selectedRecords={selectedRows}
        onSelectedRecordsChange={(records) =>
          onSelectionChange(new Set(records.map((record) => record.rowId)))
        }
        rowBackgroundColor={(row) =>
          row.issues.length > 0 ? "red.2" : undefined
        }
        page={effectivePage}
        onPageChange={setPage}
        totalRecords={rows.length}
        recordsPerPage={recordsPerPage}
        onRecordsPerPageChange={setRecordsPerPage}
        recordsPerPageOptions={RECORDS_PER_PAGE_OPTIONS}
        recordsPerPageLabel="Rows per page"
        withTableBorder
        highlightOnHover
        striped={false}
        minHeight={160}
        emptyState={<Text p="xl">No rows to import.</Text>}
      />

      <CandidateTray
        opened={trayOpen}
        onClose={() => setTrayOpen(false)}
        photos={tray}
        rowLabels={rowLabels}
        onMoveToRow={movePhoto}
      />

      <PhotoManagerModal
        opened={managingRow !== null}
        onClose={() => setManagingRowId(null)}
        row={managingRow}
        rowLabels={rowLabels}
        photosById={photosById}
        onReorder={(from, to) =>
          managingRow === null
            ? undefined
            : onReorderPhoto(managingRow.rowId, from, to)
        }
        onMoveToRow={movePhoto}
        onRemove={(entryId) => {
          setPhotoNotice(null);
          onRemovePhoto(entryId);
        }}
      />

      <Group justify="space-between" mt="xl">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Group gap="sm">
          {blockedCount > 0 ? (
            <Button
              color="red"
              variant="filled"
              leftSection={<IconAlertTriangle size={16} />}
              onClick={jumpToInvalid}
            >
              Fix {blockedCount} row{blockedCount === 1 ? "" : "s"} to continue
            </Button>
          ) : null}
          <Button onClick={onConfirm} disabled={confirmDisabled || expired}>
            Confirm {selectedRows.length} artwork
            {selectedRows.length === 1 ? "" : "s"}
          </Button>
        </Group>
      </Group>
    </>
  );
};

export default PdfReviewStep;
