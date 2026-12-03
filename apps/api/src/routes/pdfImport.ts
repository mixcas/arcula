// The PDF import routes.
//
//   POST /catalogues/{cid}/import/pdf                 create a job
//   POST /catalogues/{cid}/import/pdf/{jobId}/presign batch-presign candidate uploads
//   GET  /catalogues/{cid}/import/pdf/{jobId}         poll status/result/progress
//   POST /catalogues/{cid}/import/pdf/{jobId}/analyze store transcript, claim quota, dispatch
//   POST /catalogues/{cid}/import/pdf/{jobId}/retry   re-run failed chunks, no quota
//   POST /catalogues/{cid}/import/pdf/{jobId}/confirm validate rows, save payload, dispatch
//
// Every route is behind the session and then membership of the Catalogue.
// A `:jobId` belonging to another account or another Catalogue is the same
// not-found as a missing one. The routes own the status codes and the
// envelope; the cores in `pdfImport/` take a user id and import no Hono type.
//
// The static path under `/import/pdf` is the create route, not a `:jobId`,
// so it cannot shadow the single-job reads.

import { Hono } from "hono";
import {
  pdfImportAnalyzeSchema,
  pdfImportConfirmSchema,
  pdfImportCreateSchema,
  pdfImportPresignSchema,
  type PdfImportAnalyzePayload,
  type PdfImportConfirmPayload,
  type PdfImportCreatePayload,
  type PdfImportPresignPayload,
} from "@arcula/shared";
import { requireMemberCatalogue } from "../authorize";
import { param, parseBody } from "../http";
import { discardPdfImport } from "../pdfImport/discard";
import { dispatchPdfImport } from "../pdfImport/dispatch";
import {
  createPdfImport,
  findActivePdfImport,
  memberPdfImportFor,
  startPdfImportAnalysis,
  startPdfImportConfirm,
  startPdfImportRetry,
} from "../pdfImport/jobs";
import { presignPdfImportUploads } from "../pdfImport/presign";
import { serializePdfImport } from "../serialize";
import { requireSession } from "../session";

export const pdfImportRoutes = new Hono();

// POST …/import/pdf — create the job the browser stages candidates under.
pdfImportRoutes.post(
  "/catalogues/:catalogueId/import/pdf",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    // Membership is asked before the body is parsed, as every member route
    // does: a non-member's malformed payload is the refusal, not a 400.
    await requireMemberCatalogue(c, catalogueId);
    const payload: PdfImportCreatePayload = await parseBody(
      c,
      pdfImportCreateSchema,
    );
    const job = await createPdfImport(c.get("user").id, catalogueId, payload);
    return c.json(serializePdfImport(job), 201);
  },
);

// POST …/presign — one batch of PUT targets under the job's own prefix.
// Ownership is asked BEFORE the body is parsed, so another member's job is the
// same not-found as a missing one even when the body is malformed.
pdfImportRoutes.post(
  "/catalogues/:catalogueId/import/pdf/:jobId/presign",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    const jobId = param(c, "jobId");
    const loaded = await memberPdfImportFor(
      c.get("user").id,
      catalogueId,
      jobId,
    );
    const payload: PdfImportPresignPayload = await parseBody(
      c,
      pdfImportPresignSchema,
    );
    const answer = await presignPdfImportUploads(
      c.get("user").id,
      catalogueId,
      jobId,
      payload,
      loaded,
    );
    return c.json(answer);
  },
);

// GET …/import/pdf/active — the caller's unfinished job, or `null`. It is
// registered BEFORE the `:jobId` read: Hono matches in registration order, and
// "active" is a job id shape the poll route would otherwise swallow.
pdfImportRoutes.get(
  "/catalogues/:catalogueId/import/pdf/active",
  requireSession,
  async (c) => {
    const catalogue = await requireMemberCatalogue(c, param(c, "catalogueId"));
    const job = await findActivePdfImport(c.get("user").id, catalogue.id);
    return c.json(job === null ? null : serializePdfImport(job));
  },
);

// GET …/import/pdf/{jobId} — the poll the review and import steps drive.
pdfImportRoutes.get(
  "/catalogues/:catalogueId/import/pdf/:jobId",
  requireSession,
  async (c) => {
    const { job } = await memberPdfImportFor(
      c.get("user").id,
      param(c, "catalogueId"),
      param(c, "jobId"),
    );
    return c.json(serializePdfImport(job));
  },
);

// DELETE …/import/pdf/{jobId} — discard the job and sweep its staged prefix.
// The row survives as `discarded`: the daily quota and the seven-day expiry
// still count it. 204, like the Selection delete: the job is terminal and
// `GET …/active` is the next read the browser makes.
pdfImportRoutes.delete(
  "/catalogues/:catalogueId/import/pdf/:jobId",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    const jobId = param(c, "jobId");
    const loaded = await memberPdfImportFor(
      c.get("user").id,
      catalogueId,
      jobId,
    );
    await discardPdfImport(c.get("user").id, catalogueId, jobId, loaded);
    return c.body(null, 204);
  },
);

// POST …/analyze — store the transcript and chunk plan, claim the day's
// allowance, flip to `analyzing`, then self-invoke the worker.
pdfImportRoutes.post(
  "/catalogues/:catalogueId/import/pdf/:jobId/analyze",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    const jobId = param(c, "jobId");
    const loaded = await memberPdfImportFor(
      c.get("user").id,
      catalogueId,
      jobId,
    );
    const payload: PdfImportAnalyzePayload = await parseBody(
      c,
      pdfImportAnalyzeSchema,
    );
    const job = await startPdfImportAnalysis(
      c.get("user").id,
      catalogueId,
      jobId,
      payload,
      loaded,
    );
    await dispatchPdfImport({
      type: "pdf-import",
      action: "analyze",
      jobId: job.id,
    });
    return c.json(serializePdfImport(job), 202);
  },
);

// POST …/retry — re-run only the chunks that failed. It claims no daily
// allowance: the pages were already paid for when the job was analysed.
pdfImportRoutes.post(
  "/catalogues/:catalogueId/import/pdf/:jobId/retry",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    const jobId = param(c, "jobId");
    const loaded = await memberPdfImportFor(
      c.get("user").id,
      catalogueId,
      jobId,
    );
    const job = await startPdfImportRetry(
      c.get("user").id,
      catalogueId,
      jobId,
      loaded,
    );
    await dispatchPdfImport({
      type: "pdf-import",
      action: "retry",
      jobId: job.id,
    });
    return c.json(serializePdfImport(job), 202);
  },
);

// POST …/confirm — validate every reviewed row against `artworkSchema`, mint
// the destination ids, save the payload, flip to `confirming`, then dispatch.
pdfImportRoutes.post(
  "/catalogues/:catalogueId/import/pdf/:jobId/confirm",
  requireSession,
  async (c) => {
    const catalogueId = param(c, "catalogueId");
    const jobId = param(c, "jobId");
    const loaded = await memberPdfImportFor(
      c.get("user").id,
      catalogueId,
      jobId,
    );
    const payload: PdfImportConfirmPayload = await parseBody(
      c,
      pdfImportConfirmSchema,
    );
    const job = await startPdfImportConfirm(
      c.get("user").id,
      catalogueId,
      jobId,
      payload,
      loaded,
    );
    await dispatchPdfImport({
      type: "pdf-import",
      action: "confirm",
      jobId: job.id,
    });
    return c.json(serializePdfImport(job), 202);
  },
);
