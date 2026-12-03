// The PDF import worker: one function the Lambda's internal event and the
// local Bun dev process both call.
//
// `analyze` reads the saved transcript, runs the 20-page chunks, merges their
// overlap, adapts the rows to the Catalogue and reaches Review (`ready`) —
// or `failed` only when every chunk failed. `confirm` replays the saved
// payload and lands the works.
//
// The model transport is injected; the default is the env-configured real
// one. Nothing here reads `process.env` directly (`env.ts` is the reader).

import { and, eq } from "drizzle-orm";
import { pdfImports as pdfImportsTable } from "@arcula/db";
import {
  IMPORTED_WORK_STATUS,
  pdfArtworkReviewValuesSchema,
  pdfCandidateSchema,
  type PdfImportResult,
} from "@arcula/shared";
import { loadCatalogue } from "../authorize";
import { db } from "../db";
import { openRouterApiKey, openRouterModel } from "../env";
import {
  analyzeChunks,
  pdfChunkStateSchema,
  type AnalyzeChunksDeps,
  type PdfChunkState,
} from "./analyze";
import { adaptRows } from "./adapt";
import { confirmPdfImport } from "./confirm";
import { linkCandidates } from "./link";
import { mergeChunkRows } from "./merge";
import { createOpenRouter, type Complete } from "./openRouter";

export interface PdfImportEvent {
  type: "pdf-import";
  action: "analyze" | "confirm";
  jobId: string;
}

export interface PdfImportWorkerDeps {
  complete?: Complete;
  model?: string;
  retryDelayMs?: number;
}

// The in-process worker's dependencies. Empty in production, where the real
// transport is built from the environment; an API test replaces it so a
// route-dispatched job and the Lambda's internal event both use a fake model.
let localDeps: PdfImportWorkerDeps = {};

export function configurePdfImportWorker(deps: PdfImportWorkerDeps): void {
  localDeps = deps;
}

export const isPdfImportEvent = (event: unknown): event is PdfImportEvent => {
  if (typeof event !== "object" || event === null) return false;
  const candidate = event as {
    type?: unknown;
    action?: unknown;
    jobId?: unknown;
  };
  return (
    candidate.type === "pdf-import" &&
    (candidate.action === "analyze" || candidate.action === "confirm") &&
    typeof candidate.jobId === "string"
  );
};

/**
 * Stamp the job failed while it is still analysing. The `status` predicate is
 * what makes discarding an in-flight analysis safe: the member may discard an
 * `analyzing` job, and a worker finishing afterwards must not resurrect it.
 */
const markFailed = async (jobId: string, message: string): Promise<void> => {
  await db
    .update(pdfImportsTable)
    .set({ status: "failed", error: message, updatedAt: new Date() })
    .where(
      and(
        eq(pdfImportsTable.id, jobId),
        eq(pdfImportsTable.status, "analyzing"),
      ),
    );
};

const analyzePdfImportJob = async (
  jobId: string,
  deps: PdfImportWorkerDeps,
): Promise<void> => {
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  // A second delivery after the first completed (or a discard) is a no-op.
  if (!job || job.status !== "analyzing") return;

  const state = pdfChunkStateSchema.safeParse(job.chunks);
  if (!state.success) {
    await markFailed(
      jobId,
      "The saved transcript and chunk plan are malformed",
    );
    return;
  }
  const saved: PdfChunkState = state.data;
  if (saved.transcript.trim() === "" || saved.chunks.length === 0) {
    await markFailed(jobId, "The import has no transcript to analyse");
    return;
  }

  const candidates = pdfCandidateSchema.array().safeParse(job.candidates);
  if (!candidates.success) {
    await markFailed(jobId, "The import's candidate photos are malformed");
    return;
  }

  const complete =
    deps.complete ??
    (openRouterApiKey === "" ? null : createOpenRouter(openRouterApiKey));
  if (complete === null) {
    await markFailed(
      jobId,
      "OpenRouter is not configured on this server (OPENROUTER_API_KEY is empty)",
    );
    return;
  }

  const catalogue = await loadCatalogue(job.catalogueId);
  if (!catalogue) {
    await markFailed(jobId, "The target catalogue no longer exists");
    return;
  }

  const analysisDeps: AnalyzeChunksDeps = {
    complete,
    model: deps.model ?? openRouterModel,
    retryDelayMs: deps.retryDelayMs,
  };
  const outcome = await analyzeChunks(analysisDeps, {
    transcript: saved.transcript,
    chunks: saved.chunks,
  });

  const failedPageRanges = outcome.chunks
    .filter((chunk) => chunk.status === "failed")
    .map((chunk) => ({ fromPage: chunk.fromPage, toPage: chunk.toPage }));

  // Every page range failed: there is nothing to review.
  if (outcome.chunkRows.length === 0) {
    await db
      .update(pdfImportsTable)
      .set({
        status: "failed",
        chunks: { ...saved, chunks: outcome.chunks },
        error:
          outcome.chunks[0]?.error ??
          "No page range could be read from this PDF",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(pdfImportsTable.id, jobId),
          eq(pdfImportsTable.status, "analyzing"),
        ),
      );
    return;
  }

  const merged = mergeChunkRows(outcome.chunkRows);
  const adapted = adaptRows(merged, catalogue);
  // Linking runs after adaptation so a Portfolio's prefilled artist name is
  // the same fact Review shows, and before the rows are serialized so every
  // assignment is part of the result the browser polls.
  const photos = linkCandidates(
    adapted.rows,
    candidates.data,
    saved.pageText ?? [],
  );
  const rows = adapted.rows.map((row, index) => ({
    rowId: `row-${index}`,
    values: pdfArtworkReviewValuesSchema.parse({
      ...row,
      status: IMPORTED_WORK_STATUS,
    }),
    ...(row.sourcePages === undefined ? {} : { sourcePages: row.sourcePages }),
    ...(row.possibleDuplicate === true ? { possibleDuplicate: true } : {}),
    photos: photos[index],
  }));
  const result: PdfImportResult = {
    rows,
    skippedFields: adapted.skippedFields,
    warnings: [],
    failedPageRanges,
  };

  await db
    .update(pdfImportsTable)
    .set({
      status: "ready",
      chunks: { ...saved, chunks: outcome.chunks },
      result,
      error: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(pdfImportsTable.id, jobId),
        eq(pdfImportsTable.status, "analyzing"),
      ),
    );
};

/**
 * Run one internal event. Analyze failures are stamped on the row rather than
 * thrown, so an asynchronous Lambda retry sees a terminal state instead of a
 * job stuck in `analyzing`.
 */
export async function runPdfImportJob(
  event: PdfImportEvent,
  deps: PdfImportWorkerDeps = localDeps,
): Promise<void> {
  if (event.action === "confirm") {
    await confirmPdfImport(event.jobId);
    return;
  }
  try {
    await analyzePdfImportJob(event.jobId, deps);
  } catch (error) {
    console.error("[pdf-import] analyze failed", error);
    await markFailed(
      event.jobId,
      error instanceof Error ? error.message : "The analysis failed",
    );
  }
}
