/**
 * The PDF import service layer.
 *
 * Every answer is the job document, parsed through `pdfImportReadSchema`, so a
 * server reshape is a boundary error rather than a half-shaped review table.
 * A missing job folds to `null`, exactly like `catalogueService.getCatalogue`:
 * the page then shows not-found instead of polling forever.
 *
 * The source PDF is never part of any request. Creating a job sends the name
 * and the page count the browser already measured; the candidate photos are
 * staged under the job's own prefix and analysis sends their metadata, the
 * transcript the worker produced and the positioned page text the linker uses.
 */

import {
  pdfImportPresignResponseSchema,
  pdfImportReadSchema,
  type PdfCandidate,
  type PdfConfirmRow,
  type PdfImportPresignEntry,
  type PdfImportPresignResponse,
  type PdfImportRead,
  type PdfPageText,
} from "@arcula/shared";
import type { PdfCandidateUpload } from "@/components/manage/import/pdf/pdfPages";
import { ApiRequestError, apiRequest } from "./api";
import { MediaUploadError } from "./uploadError";

const base = (catalogueId: string, jobId?: string) =>
  `/api/v1/catalogues/${catalogueId}/import/pdf${
    jobId === undefined ? "" : `/${jobId}`
  }`;

/** How many direct PUTs one staging batch keeps in flight. */
const UPLOAD_CONCURRENCY = 6;

/** The target identity: one entry may have an original and one thumbnail. */
const targetKey = (entryId: string, variant?: string): string =>
  `${entryId}/${variant ?? "original"}`;

/**
 * Put one encoded blob straight to storage.
 *
 * The headers are the ones the signature covers, sent verbatim. The URL is a
 * bearer token for this one object, so the session cookie is not sent (`omit`)
 * and the URL never reaches an error message. A failure is a staging failure,
 * not an API envelope.
 */
const putStaged = async (
  target: { uploadUrl: string; method: "PUT"; headers: Record<string, string> },
  blob: Blob,
): Promise<void> => {
  let response: Response;
  try {
    response = await fetch(target.uploadUrl, {
      method: target.method,
      headers: target.headers,
      body: blob,
      credentials: "omit",
    });
  } catch {
    throw new MediaUploadError();
  }
  if (!response.ok) {
    throw new MediaUploadError();
  }
};

/** Run at most `limit` calls at a time, in input order. */
const forEachBounded = async <T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      await run(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
};

interface StagedTarget {
  entryId: string;
  variant?: "square_sm";
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  url: string;
}

export const pdfImportService = {
  /** POST …/import/pdf — mint a job the browser can analyse against. */
  async create(
    catalogueId: string,
    payload: { fileName: string; pageCount: number },
  ): Promise<PdfImportRead> {
    const row = await apiRequest<unknown>(base(catalogueId), {
      method: "POST",
      body: { ...payload, candidates: [] },
    });
    return pdfImportReadSchema.parse(row);
  },

  /** GET …/import/pdf/:jobId — the poll review and import drive. */
  async get(catalogueId: string, jobId: string): Promise<PdfImportRead | null> {
    try {
      const row = await apiRequest<unknown>(base(catalogueId, jobId));
      return pdfImportReadSchema.parse(row);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        return null;
      }
      throw err;
    }
  },

  /** POST …/presign — one batch of PUT targets under the job's prefix. */
  async presignCandidates(
    catalogueId: string,
    jobId: string,
    entries: PdfImportPresignEntry[],
  ): Promise<PdfImportPresignResponse> {
    const row = await apiRequest<unknown>(
      `${base(catalogueId, jobId)}/presign`,
      { method: "POST", body: { entries } },
    );
    return pdfImportPresignResponseSchema.parse(row);
  },

  /**
   * Stage every candidate's original and `square_sm` review thumbnail.
   *
   * One presign names both objects per candidate; the PUTs then run six at a
   * time. The answer is the presign targets, which carry the proxy `url` the
   * review needs for an in-session preview.
   */
  async stageCandidates(
    catalogueId: string,
    jobId: string,
    uploads: readonly PdfCandidateUpload[],
  ): Promise<PdfImportPresignResponse> {
    if (uploads.length === 0) return [];

    const entries: PdfImportPresignEntry[] = uploads.flatMap((upload) => [
      {
        entryId: upload.candidate.entryId,
        contentType:
          upload.original.type === "" ? "image/jpeg" : upload.original.type,
        size: upload.original.size,
        name: upload.candidate.name,
      },
      {
        entryId: upload.candidate.entryId,
        contentType: "image/webp",
        size: upload.thumbnail.size,
        name: upload.candidate.name,
        variant: "square_sm" as const,
      },
    ]);

    const targets = await pdfImportService.presignCandidates(
      catalogueId,
      jobId,
      entries,
    );
    const byTarget = new Map<string, StagedTarget>(
      targets.map((target) => [
        targetKey(target.entryId, target.variant),
        target,
      ]),
    );
    const puts = uploads.flatMap((upload) => {
      const original = byTarget.get(targetKey(upload.candidate.entryId));
      const thumbnail = byTarget.get(
        targetKey(upload.candidate.entryId, "square_sm"),
      );
      if (original === undefined || thumbnail === undefined) {
        throw new Error("The upload targets were incomplete");
      }
      return [
        { target: original, blob: upload.original },
        { target: thumbnail, blob: upload.thumbnail },
      ];
    });

    await forEachBounded(puts, UPLOAD_CONCURRENCY, (put) =>
      putStaged(put.target, put.blob),
    );
    return targets;
  },

  /** POST …/analyze — the transcript, candidate metadata and page text. */
  async analyze(
    catalogueId: string,
    jobId: string,
    payload: {
      transcript: string;
      candidates?: PdfCandidate[];
      pageText?: PdfPageText[];
    },
  ): Promise<PdfImportRead> {
    const row = await apiRequest<unknown>(
      `${base(catalogueId, jobId)}/analyze`,
      {
        method: "POST",
        body: {
          transcript: payload.transcript,
          candidates: payload.candidates ?? [],
          pageText: payload.pageText,
        },
      },
    );
    return pdfImportReadSchema.parse(row);
  },

  /** POST …/confirm — the selected review rows, once. */
  async confirm(
    catalogueId: string,
    jobId: string,
    rows: PdfConfirmRow[],
  ): Promise<PdfImportRead> {
    const row = await apiRequest<unknown>(
      `${base(catalogueId, jobId)}/confirm`,
      {
        method: "POST",
        body: { rows },
      },
    );
    return pdfImportReadSchema.parse(row);
  },
};
