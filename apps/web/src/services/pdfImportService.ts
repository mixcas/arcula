/**
 * The PDF import service layer.
 *
 * Every answer is the job document, parsed through `pdfImportReadSchema`, so a
 * server reshape is a boundary error rather than a half-shaped review table.
 * A missing job folds to `null`, exactly like `catalogueService.getCatalogue`:
 * the page then shows not-found instead of polling forever.
 *
 * The source PDF is never part of any request. Creating a job sends the name,
 * the page count the browser already measured, and (in a later slice) the
 * candidate metadata; analysis sends the transcript the worker produced.
 */

import {
  pdfImportReadSchema,
  type PdfConfirmRow,
  type PdfImportRead,
} from "@arcula/shared";
import { ApiRequestError, apiRequest } from "./api";

const base = (catalogueId: string, jobId?: string) =>
  `/api/v1/catalogues/${catalogueId}/import/pdf${
    jobId === undefined ? "" : `/${jobId}`
  }`;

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

  /** POST …/analyze — the transcript, never the file. */
  async analyze(
    catalogueId: string,
    jobId: string,
    payload: { transcript: string },
  ): Promise<PdfImportRead> {
    const row = await apiRequest<unknown>(
      `${base(catalogueId, jobId)}/analyze`,
      {
        method: "POST",
        body: { ...payload, candidates: [] },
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
