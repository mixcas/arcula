import { z } from "zod";
import {
  MAX_ARTWORK_PHOTOS,
  MAX_PDF_IMPORT_CANDIDATES,
  MAX_PDF_IMPORT_PAGES,
} from "../caps";
import {
  MINTED_ID_RE,
  artworkAvailabilitySchema,
  artworkSchema,
  artworkStatusSchema,
} from "./artwork";
import { wireTimestamp } from "./document";

/**
 * The PDF import's payload surface, shared by the browser and the API.
 *
 * Two families live here, and they are deliberately different shapes:
 *
 * - the **job** documents the API answers (status, chunks, candidates, the
 *   merged result and confirm progress), re-declared from the serializer the
 *   way every read schema in this package is;
 * - the **requests** the browser sends (create, analyze, confirm), strict so
 *   an unknown key is a validation error rather than a silently dropped
 *   write.
 *
 * The model's output has its own schema because it is the only object in the
 * product whose author is not us: every key is optional, no `null` or `""`
 * is admitted, and an invented field is a parse failure — which is what the
 * worker's one repair retry validates against.
 */

// ---------------------------------------------------------------------------
// Jobs, chunks and candidates
// ---------------------------------------------------------------------------

/**
 * The seven lifecycle values `pdf_imports_status_check` permits. A stored
 * value outside this enum is a server bug, narrowed by the serializer.
 */
export const pdfImportStatusSchema = z.enum([
  "uploading",
  "analyzing",
  "ready",
  "confirming",
  "imported",
  "failed",
  "discarded",
]);

export type PdfImportStatus = z.infer<typeof pdfImportStatusSchema>;

/**
 * One 20-page analysis chunk. `index` is its position in the plan
 * (`0`-based), and the page range is the 1-based window it covers. A failed
 * chunk keeps its error so Review can name the unread page range.
 */
export const pdfChunkStatusSchema = z.enum(["pending", "succeeded", "failed"]);

export type PdfChunkStatus = z.infer<typeof pdfChunkStatusSchema>;

export const pdfChunkSchema = z
  .object({
    index: z.number().int().min(0),
    fromPage: z.number().int().min(1),
    toPage: z.number().int().min(1),
    status: pdfChunkStatusSchema,
    error: z.string().optional(),
  })
  .strict();

export type PdfChunk = z.infer<typeof pdfChunkSchema>;

/**
 * One candidate photo's metadata, as the browser extracted it. The pixels are
 * never here — they are staged under the job id — so this is what review and
 * the confirm payload can address by `entryId`.
 *
 * `bounds` is the placement box in PDF page space, which the linker uses;
 * `width`/`height` are the decoded pixel dimensions, which the `< 160 px`
 * filter already judged. A `fullPage` candidate stays in the tray and is
 * never auto-assigned.
 */
export const pdfCandidateSchema = z
  .object({
    entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
    name: z.string().trim().min(1, "Name is required"),
    page: z.number().int().min(1),
    bounds: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number().nonnegative(),
        height: z.number().nonnegative(),
      })
      .strict(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fullPage: z.boolean(),
  })
  .strict();

export type PdfCandidate = z.infer<typeof pdfCandidateSchema>;

/**
 * The fixed 14-field extraction contract plus `sourcePages`.
 *
 * Every key is optional because the prompt's rule is to omit what the
 * document does not state. `acquisitionDate` is the one strict format:
 * `YYYY-MM-DD` only when the day is resolvable, otherwise omitted — never the
 * CSV normaliser's lenient bare-year conversion. `.strict()` is load-bearing:
 * a model that invents a fifteenth key must fail the parse so the repair
 * retry can correct it.
 */
export const pdfModelArtworkSchema = z
  .object({
    artistName: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    serie: z.string().trim().min(1).optional(),
    editions: z.string().trim().min(1).optional(),
    condition: z.string().trim().min(1).optional(),
    dateOfCreation: z.string().trim().min(1).optional(),
    medium: z.string().trim().min(1).optional(),
    dimensions: z.string().trim().min(1).optional(),
    acquisitionDate: z.iso.date().optional(),
    acquisitionPrice: z.string().trim().min(1).optional(),
    currentValue: z.string().trim().min(1).optional(),
    placeOfOrigin: z.string().trim().min(1).optional(),
    provenance: z.string().trim().min(1).optional(),
    notes: z.string().trim().min(1).optional(),
    sourcePages: z.array(z.number().int().min(1)).min(1).optional(),
  })
  .strict();

export type PdfModelArtwork = z.infer<typeof pdfModelArtworkSchema>;

/** The response's one top-level key: the prompt asks for `{ "artworks": [] }`. */
export const pdfModelOutputSchema = z
  .object({ artworks: z.array(pdfModelArtworkSchema) })
  .strict();

export type PdfModelOutput = z.infer<typeof pdfModelOutputSchema>;

// ---------------------------------------------------------------------------
// The merged result and the job read
// ---------------------------------------------------------------------------

/**
 * The review table's editable values: the Artwork form's fields, loosened so
 * a row the model left blank still reaches Review. The member fixes it in the
 * table, and the confirm payload is validated against `artworkSchema` — the
 * same gate every save uses — only when they press Confirm.
 */
export const pdfArtworkReviewValuesSchema = z.object({
  title: z.string().default(""),
  artistName: z.string().default(""),
  serie: z.string().optional(),
  dateOfCreation: z.string().optional(),
  medium: z.string().optional(),
  dimensions: z.string().optional(),
  editions: z.string().optional(),
  acquisitionDate: z.string().optional(),
  acquisitionPrice: z.string().optional(),
  placeOfOrigin: z.string().optional(),
  provenance: z.string().optional(),
  notes: z.string().optional(),
  condition: z.string().optional(),
  currentValue: z.string().optional(),
  status: artworkStatusSchema.default("published"),
  availability: artworkAvailabilitySchema.nullable().optional(),
});

export type PdfArtworkReviewValues = z.infer<
  typeof pdfArtworkReviewValuesSchema
>;

/**
 * One review row: a stable `rowId` (the table's selection key), the artwork
 * values the member edits, and the PDF pages the work came from.
 *
 * The stored row always carries the import status (`published`), because a
 * confirmed batch always lands Published.
 */
export const pdfImportRowSchema = z
  .object({
    rowId: z.string().min(1),
    values: pdfArtworkReviewValuesSchema,
    sourcePages: z.array(z.number().int().min(1)).optional(),
    possibleDuplicate: z.boolean().optional(),
  })
  .strict();

export type PdfImportRow = z.infer<typeof pdfImportRowSchema>;

/** A page range whose chunk failed, as Review's banner names it. */
export const pdfFailedPageRangeSchema = z
  .object({
    fromPage: z.number().int().min(1),
    toPage: z.number().int().min(1),
  })
  .strict();

export type PdfFailedPageRange = z.infer<typeof pdfFailedPageRangeSchema>;

/**
 * What analysis writes for Review. `skippedFields` names every Artwork field
 * the PDF carried but this Catalogue does not record; `failedPageRanges`
 * names what a targeted retry would re-run. `warnings` carries the
 * non-blocking text the review banner shows.
 */
export const pdfImportResultSchema = z
  .object({
    rows: z.array(pdfImportRowSchema),
    skippedFields: z.array(z.string()),
    warnings: z.array(z.string()).default([]),
    failedPageRanges: z.array(pdfFailedPageRangeSchema).default([]),
  })
  .strict();

export type PdfImportResult = z.infer<typeof pdfImportResultSchema>;

/** Live confirmation progress: `completed / total`, plus the row outcomes. */
export const pdfConfirmProgressSchema = z
  .object({
    completed: z.number().int().min(0),
    total: z.number().int().min(0),
    inserted: z.number().int().min(0),
    rejected: z.number().int().min(0),
  })
  .strict();

export type PdfConfirmProgress = z.infer<typeof pdfConfirmProgressSchema>;

/**
 * GET `…/import/pdf/:jobId` and the create/analyze/confirm answers. Timestamps
 * are the wire shape; absent optional facts are ABSENT keys, never `null`.
 */
export const pdfImportReadSchema = z
  .object({
    id: z.string(),
    catalogueId: z.string(),
    fileName: z.string(),
    pageCount: z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES),
    status: pdfImportStatusSchema,
    chunks: z.array(pdfChunkSchema),
    candidates: z.array(pdfCandidateSchema),
    result: pdfImportResultSchema.optional(),
    confirmProgress: pdfConfirmProgressSchema.optional(),
    error: z.string().optional(),
    createdAt: wireTimestamp,
    updatedAt: wireTimestamp,
    expiresAt: wireTimestamp,
    importedAt: wireTimestamp.optional(),
  })
  .strict();

export type PdfImportRead = z.infer<typeof pdfImportReadSchema>;

/** GET `…/import/pdf/active`: the caller's unfinished job, or `null`. */
export const pdfImportActiveSchema = pdfImportReadSchema.nullable();

export type PdfImportActive = z.infer<typeof pdfImportActiveSchema>;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * POST `…/import/pdf`. The browser names the file and page count it already
 * measured, plus any candidates it extracted before starting analysis. The
 * id is minted server-side, so the only id the client sends is a candidate's.
 */
export const pdfImportCreateSchema = z
  .object({
    fileName: z.string().trim().min(1, "File name is required"),
    pageCount: z
      .number()
      .int()
      .min(1)
      .max(
        MAX_PDF_IMPORT_PAGES,
        `A PDF may have at most ${MAX_PDF_IMPORT_PAGES} pages`,
      ),
    candidates: z
      .array(pdfCandidateSchema)
      .max(
        MAX_PDF_IMPORT_CANDIDATES,
        `At most ${MAX_PDF_IMPORT_CANDIDATES} candidate photos are kept`,
      )
      .default([]),
  })
  .strict();

export type PdfImportCreatePayload = z.infer<typeof pdfImportCreateSchema>;

/**
 * POST `…/import/pdf/:jobId/analyze`. Only the transcript and the candidate
 * metadata cross the wire; the source PDF never does. The server owns the
 * 20-page windowing, so a client cannot choose a different chunk shape.
 */
export const pdfImportAnalyzeSchema = z
  .object({
    transcript: z.string().min(1, "The transcript is required"),
    candidates: z
      .array(pdfCandidateSchema)
      .max(
        MAX_PDF_IMPORT_CANDIDATES,
        `At most ${MAX_PDF_IMPORT_CANDIDATES} candidate photos are kept`,
      )
      .default([]),
    scannedPages: z
      .array(z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES))
      .optional(),
  })
  .strict();

export type PdfImportAnalyzePayload = z.infer<typeof pdfImportAnalyzeSchema>;

/** One staged candidate a row would promote at Confirm. Move-only. */
export const pdfConfirmPhotoSchema = z
  .object({
    entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
  })
  .strict();

export type PdfConfirmPhoto = z.infer<typeof pdfConfirmPhotoSchema>;

/**
 * One confirmed row: the review row's editable values plus the stable
 * `rowId`, its source pages and its assigned candidate photos.
 *
 * Photos are accepted and validated in this slice (the cap, the id shape and
 * the duplicate rule) but promotion is the photo slice's job, so the worker
 * writes the artwork row only.
 */
export const pdfConfirmRowSchema = artworkSchema.extend({
  rowId: z.string().min(1),
  sourcePages: z.array(z.number().int().min(1)).optional(),
  photos: z.array(pdfConfirmPhotoSchema).max(MAX_ARTWORK_PHOTOS).default([]),
});

export type PdfConfirmRow = z.infer<typeof pdfConfirmRowSchema>;

/**
 * POST `…/import/pdf/:jobId/confirm`. Rows are validated against the same
 * `artworkSchema` as every save, and a candidate photo may be assigned to at
 * most one row in the batch (assignment is move-only).
 */
export const pdfImportConfirmSchema = z
  .object({
    rows: z.array(pdfConfirmRowSchema).min(1, "Select at least one row"),
  })
  .strict()
  .refine(
    (payload) => {
      const entryIds = payload.rows.flatMap((row) =>
        row.photos.map((photo) => photo.entryId),
      );
      return new Set(entryIds).size === entryIds.length;
    },
    {
      message: "Each photo can be assigned to only one artwork",
      path: ["rows"],
    },
  );

export type PdfImportConfirmPayload = z.infer<typeof pdfImportConfirmSchema>;
