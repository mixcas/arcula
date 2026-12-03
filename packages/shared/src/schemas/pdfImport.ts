import { z } from "zod";
import {
  MAX_ARTWORK_PHOTOS,
  MAX_PDF_IMPORT_BYTES,
  MAX_PDF_IMPORT_CANDIDATES,
  MAX_PDF_IMPORT_PAGES,
  MAX_PDF_IMPORT_UPLOADS,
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
 * `bounds` is the placement box in viewport space (origin top-left, y growing
 * down), the same space as the page text, which is what the linker compares;
 * `width`/`height` are the decoded pixel dimensions, which the `< 160 px`
 * filter already judged. A `fullPage` candidate stays in the tray and is
 * never auto-assigned.
 *
 * `pages` records every page an identical image occurred on (hash dedupe
 * keeps one candidate); `page` is always its first/primary occurrence and
 * the page `bounds` belongs to. The linker treats a candidate repeated on
 * three or more pages as a logo and keeps it out of auto-assignment.
 */
export const pdfCandidateSchema = z
  .object({
    entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
    name: z.string().trim().min(1, "Name is required"),
    page: z.number().int().min(1),
    pages: z
      .array(z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES))
      .max(MAX_PDF_IMPORT_PAGES)
      .optional(),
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
 * One textless page's render, as the browser staged it.
 *
 * A scanned page is read for metadata and is **never** a candidate photo: the
 * worker sends the staged image to the model as vision input, and Review only
 * lets the member move it into a row by hand. `entryId` names the staged
 * object (the same id grammar as a candidate's), `page` is its 1-based PDF
 * page, and `key` is the presigned staging key the worker reads and Review
 * rebuilds a preview from after a reload. The worker's prefix check is what
 * keeps the browser from making it read outside the job's own staging area.
 */
export const pdfScanRenderSchema = z
  .object({
    entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
    page: z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES),
    key: z.string().min(1, "The staged key is required"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();

export type PdfScanRender = z.infer<typeof pdfScanRenderSchema>;

/**
 * One line of positioned text on a page, in viewport space (origin top-left,
 * y growing down). The linker needs the box, not the words alone: a caption's
 * position is what relates it to a candidate, which records its own placement
 * box in the same space.
 */
export const pdfPageLineSchema = z
  .object({
    text: z.string().trim().min(1),
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  })
  .strict();

export type PdfPageLine = z.infer<typeof pdfPageLineSchema>;

/**
 * A page's positioned text, as the browser extracted it. Only the linker
 * reads this: the model still gets the plain transcript, and the stored
 * chunk state keeps the boxes for the analysis stage that runs after the
 * browser has closed.
 *
 * `lines` is bounded generously per page; 150 pages of a large catalogue stay
 * far under the API's body limit, and the bound keeps a malicious page from
 * declaring an unbounded array.
 */
export const pdfPageTextSchema = z
  .object({
    page: z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES),
    width: z.number().positive(),
    height: z.number().positive(),
    lines: z.array(pdfPageLineSchema).max(2_000),
  })
  .strict();

export type PdfPageText = z.infer<typeof pdfPageTextSchema>;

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
    /**
     * The linker's auto-assignment: candidate entry ids in display order, with
     * the first as the primary photo. Move-only — the review UI may move an id
     * between rows but never duplicates it. Absent until analysis has linked,
     * and always written by the worker that reaches Review.
     */
    photos: z
      .array(z.string().regex(MINTED_ID_RE, "Invalid entry id"))
      .max(MAX_ARTWORK_PHOTOS)
      .optional(),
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
 *
 * `uploaderId` is the job's owner — the row's `userId` — and nothing else
 * about that account. A collaborator reviewing a job needs it to rebuild the
 * staging key (`staging/{uploaderId}/{catalogueId}/{jobId}/…`) the staged
 * candidate thumbnails live under; the job itself never carries a name,
 * address or any other account fact.
 */
export const pdfImportReadSchema = z
  .object({
    id: z.string(),
    catalogueId: z.string(),
    uploaderId: z.string(),
    fileName: z.string(),
    fileSize: z.number().int().positive(),
    pageCount: z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES),
    status: pdfImportStatusSchema,
    chunks: z.array(pdfChunkSchema),
    candidates: z.array(pdfCandidateSchema),
    /**
     * The staged renders of the pages read as images. Kept apart from
     * `candidates` on purpose: a scan is not a candidate photo and does not
     * count against the 300-photo cap. It is still an addressable staged
     * entry, which is what lets the member move one into a row by hand.
     */
    scans: z.array(pdfScanRenderSchema).default([]),
    /** The 300-candidate cap's leftovers, so Review can name them after reload. */
    droppedCandidateCount: z.number().int().min(0).default(0),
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
    /** The picked file's byte size: one third of the resume identity. */
    fileSize: z
      .number()
      .int()
      .positive()
      .max(
        MAX_PDF_IMPORT_BYTES,
        `A PDF may be at most ${MAX_PDF_IMPORT_BYTES} bytes`,
      ),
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
 * POST `…/import/pdf/:jobId/analyze`. Only the transcript, the candidate
 * metadata and the scanned pages' addresses cross the wire; the source PDF
 * and the page images never do (the images are presigned PUTs). The server
 * owns the 20-page windowing, so a client cannot choose a different chunk
 * shape.
 *
 * The transcript may be empty when the document carried no text at all: a
 * fully scanned PDF is read from its page renders, so requiring a transcript
 * would refuse the one input those pages are.
 */
export const pdfImportAnalyzeSchema = z
  .object({
    transcript: z.string(),
    candidates: z
      .array(pdfCandidateSchema)
      .max(
        MAX_PDF_IMPORT_CANDIDATES,
        `At most ${MAX_PDF_IMPORT_CANDIDATES} candidate photos are kept`,
      )
      .default([]),
    /**
     * Positioned text per page, which only the deterministic linker reads.
     * Optional so a client that extracted no coordinates still analyses; the
     * cap mirrors the page ceiling.
     */
    pageText: z.array(pdfPageTextSchema).max(MAX_PDF_IMPORT_PAGES).optional(),
    scannedPages: z
      .array(z.number().int().min(1).max(MAX_PDF_IMPORT_PAGES))
      .optional(),
    /**
     * The staged renders of those textless pages, at most one per page of the
     * document. These are read as vision input for metadata only and never
     * enter the candidate set, so the 300-photo cap does not count them.
     */
    scannedPageRenders: z
      .array(pdfScanRenderSchema)
      .max(
        MAX_PDF_IMPORT_PAGES,
        `At most ${MAX_PDF_IMPORT_PAGES} scanned pages are read`,
      )
      .default([]),
    /**
     * Candidates the 300 cap (or an unencodable one) left out. Persisted with
     * the chunk state so the review banner survives a reload.
     */
    droppedCandidateCount: z.number().int().min(0).default(0),
  })
  .strict()
  .superRefine((payload, ctx) => {
    // A fully scanned document has no transcript, but only because its page
    // renders are the input; with neither, the request has nothing to read.
    if (payload.transcript === "" && payload.scannedPageRenders.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "The transcript is required",
        path: ["transcript"],
      });
    }
    // A candidate and a scan sharing an entry id would let a page render
    // overwrite (or be promoted as) a real photo. The id is the key segment,
    // so the two populations must be disjoint.
    const candidates = new Set(
      payload.candidates.map((candidate) => candidate.entryId),
    );
    for (const scan of payload.scannedPageRenders) {
      if (candidates.has(scan.entryId)) {
        ctx.addIssue({
          code: "custom",
          message: "A scanned page may not share a candidate's entry id",
          path: ["scannedPageRenders"],
        });
        return;
      }
    }
  });

export type PdfImportAnalyzePayload = z.infer<typeof pdfImportAnalyzeSchema>;

/**
 * One object the browser wants to stage under the job's own prefix.
 *
 * The declaration is all the server can judge before the bytes arrive, so it
 * carries what `checkDeclaredUpload("photo", …)` asks: the type, the size and
 * the entry id that becomes a key segment. `name` is metadata for the row the
 * confirmed work records, never part of the key.
 */
export const pdfImportPresignEntrySchema = z
  .object({
    entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
    contentType: z.string().min(1),
    size: z.number(),
    name: z.string().trim().min(1, "Name is required"),
    /**
     * The one variant a candidate may stage beside its original: the review
     * thumbnail, under the real `square_sm` key. Confirm regenerates the
     * authoritative variants from the original and never promotes this
     * object; it exists so Review can render a cheap preview.
     */
    variant: z.literal("square_sm").optional(),
  })
  .strict();

export type PdfImportPresignEntry = z.infer<typeof pdfImportPresignEntrySchema>;

/**
 * POST `…/import/pdf/:jobId/presign`. One batch may name an original plus a
 * review thumbnail per candidate and the scanned-page renders, which is why
 * the bound is three per candidate rather than the candidate cap itself.
 *
 * A duplicate `(entryId, variant)` pair is refused here, before any URL is
 * signed: two signed targets for one key would let the second upload silently
 * replace the first. A candidate's original and its `square_sm` thumbnail
 * are different keys, so the pair — not the id alone — is the identity.
 */
export const pdfImportPresignSchema = z
  .object({
    entries: z
      .array(pdfImportPresignEntrySchema)
      .min(1, "At least one upload is required")
      .max(MAX_PDF_IMPORT_UPLOADS),
  })
  .strict()
  .refine(
    (payload) =>
      new Set(
        payload.entries.map(
          (entry) => `${entry.entryId}/${entry.variant ?? "original"}`,
        ),
      ).size === payload.entries.length,
    {
      message: "Each entry id and variant may appear only once",
      path: ["entries"],
    },
  );

export type PdfImportPresignPayload = z.infer<typeof pdfImportPresignSchema>;

/**
 * One presigned target: the key the bytes land on, the URL to PUT them to and
 * the proxy path the review can render before Confirm.
 *
 * `uploadUrl` is a bearer token for one PUT — never logged — and `headers` are
 * the ones the signature covers (the content type included). `url` is the
 * app's own proxy path, the same `url` every other wire shape uses; `key` is
 * the storage key, which Review does not need but a future cleanup or a
 * diagnostic might name.
 */
export const pdfImportPresignResponseEntrySchema = z
  .object({
    entryId: z.string(),
    /** Absent for an original; `square_sm` for the review thumbnail. */
    variant: z.literal("square_sm").optional(),
    key: z.string(),
    /** The presigned storage URL. Treat as a secret. */
    uploadUrl: z.string(),
    method: z.literal("PUT"),
    /** Headers the client must send verbatim with the PUT. */
    headers: z.record(z.string(), z.string()),
    /** The staged object's proxy path, for previews. */
    url: z.string(),
    /** ISO-8601 UTC instant at which `uploadUrl` stops working. */
    expiresAt: z.string(),
  })
  .strict();

export type PdfImportPresignResponseEntry = z.infer<
  typeof pdfImportPresignResponseEntrySchema
>;

/** The batch answer, in request order. */
export const pdfImportPresignResponseSchema = z.array(
  pdfImportPresignResponseEntrySchema,
);

export type PdfImportPresignResponse = z.infer<
  typeof pdfImportPresignResponseSchema
>;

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
