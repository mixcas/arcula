import React, { useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Group, Text } from "@mantine/core";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import { IconFileTypePdf, IconPlus } from "@tabler/icons-react";
import {
  IMPORT_FIELD_BY_KEY,
  type ImportFieldKey,
  type PdfCandidate,
  type PdfFailedPageRange,
} from "@arcula/shared";
import EditableCell from "../../cells/EditableCell";
import type { PdfReviewRow } from "../pdfRowModel";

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
  /** Every candidate photo the import extracted, in rank order. */
  candidates: PdfCandidate[];
  /** The staged `square_sm` preview URL by candidate entry id, this session. */
  candidatePreviews: Record<string, string>;
  /** Candidates the cap, or an unencodable one, left out. */
  droppedCandidateCount: number;
  /** Whether this session still holds the chosen File. */
  hasSourceFile: boolean;
  /** Open the local file, or adopt the one the hidden input returned. */
  onViewSource: (file?: File) => void;
}

/**
 * Stepper step 3: the extracted rows, editable cell by cell.
 *
 * The gate is the CSV review table's: every *selected* row must pass the same
 * `artworkSchema`, so fixing the cell or deselecting the row are the two ways
 * out. `possibleDuplicate` and failed page ranges are warnings, never blocks —
 * the member decides. Add row starts blocked like any row with no Title yet.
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
  droppedCandidateCount,
  hasSourceFile,
  onViewSource,
}) => {
  const [page, setPage] = useState(1);
  const [recordsPerPage, setRecordsPerPage] = useState(
    RECORDS_PER_PAGE_OPTIONS[0],
  );
  const sourceInputRef = useRef<HTMLInputElement>(null);

  const pageCount = Math.max(1, Math.ceil(rows.length / recordsPerPage));
  const effectivePage = Math.min(page, pageCount);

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
  const confirmDisabled = selectedRows.length === 0 || blockedCount > 0;

  const columns = useMemo<DataTableColumn<PdfReviewRow>[]>(
    () =>
      fields.map((field) => {
        const meta = IMPORT_FIELD_BY_KEY[field];
        return {
          accessor: field,
          title: meta.label,
          toggleable: fields.length > 6,
          width: field === "notes" ? 280 : undefined,
          render: (row) => {
            const fieldIssue = row.issues.find(
              (issue) => issue.field === field,
            );
            return (
              <Group
                gap={4}
                wrap="nowrap"
                align="flex-start"
                data-field={field}
                data-row-id={row.rowId}
              >
                <EditableCell
                  value={row.values[field] ?? ""}
                  multiline={meta.kind === "multiline"}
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
      }),
    [fields, onEditCell],
  );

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
              — {blockedCount} selected{" "}
              {blockedCount === 1 ? "row has" : "rows have"} a problem. Fix the
              cell in place, or deselect the row, to unblock.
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
      </Alert>

      {skippedFields.length > 0 ? (
        <Alert color="gray" mb="md" title="Some details were left out">
          <Text size="sm">
            {skippedLabels.join(", ")} — not recorded by this catalogue.
          </Text>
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
        storeColumnsKey="artwork-pdf-import-fields"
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

      <Group justify="space-between" mt="xl">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onConfirm} disabled={confirmDisabled}>
          {blockedCount > 0
            ? `Fix ${blockedCount} selected row${blockedCount === 1 ? "" : "s"} to continue`
            : `Confirm ${selectedRows.length} artwork${selectedRows.length === 1 ? "" : "s"}`}
        </Button>
      </Group>
    </>
  );
};

export default PdfReviewStep;
