/**
 * The PDF import's review model: job rows → editable rows → a confirm payload.
 *
 * The API's result already holds the values and the warnings; this module only
 * adds live validation and the two conversions the page needs. It calls
 * `validateImportRow` directly (rather than widening the CSV row type) because
 * a PDF row carries facts CSV rows do not — `sourcePages` and the non-blocking
 * `possibleDuplicate` — and forcing it through `ImportRow` would drop them.
 */

import {
  mintId,
  pdfArtworkReviewValuesSchema,
  validateImportRow,
  type ImportRowIssue,
  type ImportRowValues,
  type PdfArtworkReviewValues,
  type PdfConfirmRow,
  type PdfImportRow,
} from "@arcula/shared";

/** One review row: the job's row plus validation recomputed on every edit. */
export interface PdfReviewRow extends PdfImportRow {
  issues: ImportRowIssue[];
}

/**
 * The review values with every optional field as "": the shape
 * `validateImportRow` takes. `validateImportRow` is the CSV pipeline's one
 * validation entry point, so using it keeps the PDF and CSV messages
 * byte-identical to the Add/Edit forms'.
 */
const toImportRowValues = (
  values: PdfArtworkReviewValues,
): ImportRowValues => ({
  title: values.title,
  artistName: values.artistName,
  serie: values.serie ?? "",
  dateOfCreation: values.dateOfCreation ?? "",
  medium: values.medium ?? "",
  dimensions: values.dimensions ?? "",
  editions: values.editions ?? "",
  acquisitionDate: values.acquisitionDate ?? "",
  acquisitionPrice: values.acquisitionPrice ?? "",
  placeOfOrigin: values.placeOfOrigin ?? "",
  provenance: values.provenance ?? "",
  notes: values.notes ?? "",
  condition: values.condition ?? "",
  currentValue: values.currentValue ?? "",
});

/** Recompute every row's issues; the review table renders this list. */
export const attachPdfIssues = (
  rows: readonly PdfImportRow[],
): PdfReviewRow[] =>
  rows.map((row) => ({
    ...row,
    issues: validateImportRow(toImportRowValues(row.values)),
  }));

/** A blank row a member adds: blocked until both required fields are filled. */
export const newPdfRow = (): PdfImportRow => ({
  rowId: mintId(),
  values: pdfArtworkReviewValuesSchema.parse({}),
});

/**
 * One row as the confirm route takes it: the artwork values, its stable
 * `rowId`, its source pages, and no photos — candidate promotion is the photo
 * slice's job, and this slice never invents an assignment.
 */
export const toConfirmRow = (row: PdfImportRow): PdfConfirmRow => ({
  ...toImportRowValues(row.values),
  status: row.values.status,
  availability: row.values.availability ?? null,
  rowId: row.rowId,
  photos: [],
  ...(row.sourcePages === undefined ? {} : { sourcePages: row.sourcePages }),
});

/** A row is importable when live validation found nothing to fix. */
export const isPdfRowImportable = (row: PdfReviewRow): boolean =>
  row.issues.length === 0;
