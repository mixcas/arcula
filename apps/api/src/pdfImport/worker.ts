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
  ARTWORK_FIELD_KEYS,
  IMPORTED_WORK_STATUS,
  pdfArtworkReviewValuesSchema,
  pdfCandidateSchema,
  pdfImportResultSchema,
  type PdfChunk,
  type PdfImportResult,
  type PdfImportRow,
  type PdfScanRender,
} from "@arcula/shared";
import { loadCatalogue } from "../authorize";
import { db } from "../db";
import { openRouterApiKey, openRouterModel } from "../env";
import { stagedJobPrefix } from "../media/keys";
import { readObject } from "../storage";
import {
  analyzeChunks,
  pdfChunkStateSchema,
  type AnalyzeChunksDeps,
  type PdfChunkState,
} from "./analyze";
import { adaptRows } from "./adapt";
import { confirmPdfImport } from "./confirm";
import { linkCandidates } from "./link";
import { excludeExistingWorks, mergeChunkRows } from "./merge";
import { createOpenRouter, type Complete } from "./openRouter";
import type { ChunkScan } from "./prompt";

/**
 * The three internal actions. The spec's `analyze | confirm` list is
 * illustrative: `retry` is the same in-process/Lambda worker action for the
 * targeted re-run, and it is deliberately dispatched exactly like analyze.
 */
export interface PdfImportEvent {
  type: "pdf-import";
  action: "analyze" | "confirm" | "retry";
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
    (candidate.action === "analyze" ||
      candidate.action === "confirm" ||
      candidate.action === "retry") &&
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

/**
 * The staged-render reader: storage, restricted to the job's own prefix.
 *
 * The key rides the analyze body, so it is client-supplied. Reading it with
 * the server's credentials and shipping the bytes to OpenRouter would be a
 * cross-tenant read if a forged key were followed; the prefix test is the
 * boundary, exactly as the presign route's own key builder is.
 */
const scanReaderFor =
  (job: typeof pdfImportsTable.$inferSelect) =>
  async (scan: PdfScanRender): Promise<ChunkScan> => {
    const prefix = stagedJobPrefix(job.userId, job.catalogueId, job.id);
    if (!scan.key.startsWith(prefix)) {
      throw new Error(
        "A scanned page render is outside the import's staging prefix",
      );
    }
    const object = await readObject(scan.key);
    return {
      page: scan.page,
      contentType: object.contentType ?? "image/jpeg",
      bytes: object.bytes,
    };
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
  // Persist the plan after every chunk so the read step's pending window
  // advances. The status predicate keeps a discard made mid-analysis from
  // being overwritten by a progress write.
  const persistChunks = async (chunks: readonly PdfChunk[]): Promise<void> => {
    await db
      .update(pdfImportsTable)
      .set({ chunks: { ...saved, chunks }, updatedAt: new Date() })
      .where(
        and(
          eq(pdfImportsTable.id, jobId),
          eq(pdfImportsTable.status, "analyzing"),
        ),
      );
  };
  if (saved.transcript.trim() === "" && saved.scans.length === 0) {
    await markFailed(jobId, "The import has no transcript to analyse");
    return;
  }
  if (saved.chunks.length === 0) {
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
    readScan: scanReaderFor(job),
  };
  const outcome = await analyzeChunks(analysisDeps, {
    transcript: saved.transcript,
    chunks: saved.chunks,
    scans: saved.scans,
    onChunk: persistChunks,
  });

  const failedPageRanges = failedRangesOf(outcome.chunks);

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
 * The failed page ranges of a chunk plan, as Review's banner names them.
 */
const failedRangesOf = (chunks: readonly PdfChunk[]) =>
  chunks
    .filter((chunk) => chunk.status === "failed")
    .map((chunk) => ({ fromPage: chunk.fromPage, toPage: chunk.toPage }));

/**
 * POST `…/retry`'s worker: re-run only the chunks that failed, fold their
 * rows into the result Review already holds, and return to `ready`.
 *
 * A work on the boundary with a chunk that already succeeded comes back from
 * the retried window; the existing row wins, keeping its `rowId` and the
 * member's photo assignments, and only genuinely new works are adapted and
 * appended. Existing rows are never re-linked and their photos are never
 * cleared. If every retried chunk fails again the batch is not sunk: the
 * previous rows stay and the banner keeps naming the unread ranges.
 */
const retryPdfImportJob = async (
  jobId: string,
  deps: PdfImportWorkerDeps,
): Promise<void> => {
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  if (!job || job.status !== "analyzing") return;

  const state = pdfChunkStateSchema.safeParse(job.chunks);
  const result = pdfImportResultSchema.safeParse(job.result);
  if (!state.success || !result.success) {
    await markFailed(jobId, "The saved analysis state is malformed");
    return;
  }
  const saved: PdfChunkState = state.data;
  const existing: PdfImportResult = result.data;

  const failed = saved.chunks.filter((chunk) => chunk.status === "failed");
  if (failed.length === 0) {
    await db
      .update(pdfImportsTable)
      .set({ status: "ready", error: null, updatedAt: new Date() })
      .where(
        and(
          eq(pdfImportsTable.id, jobId),
          eq(pdfImportsTable.status, "analyzing"),
        ),
      );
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

  const persistRetriedChunks = async (
    retried: readonly PdfChunk[],
  ): Promise<void> => {
    const byIndex = new Map(retried.map((chunk) => [chunk.index, chunk]));
    const chunks = saved.chunks.map(
      (chunk) => byIndex.get(chunk.index) ?? chunk,
    );
    await db
      .update(pdfImportsTable)
      .set({ chunks: { ...saved, chunks }, updatedAt: new Date() })
      .where(
        and(
          eq(pdfImportsTable.id, jobId),
          eq(pdfImportsTable.status, "analyzing"),
        ),
      );
  };
  const outcome = await analyzeChunks(
    {
      complete,
      model: deps.model ?? openRouterModel,
      retryDelayMs: deps.retryDelayMs,
      readScan: scanReaderFor(job),
    },
    {
      transcript: saved.transcript,
      chunks: failed,
      scans: saved.scans,
      onChunk: persistRetriedChunks,
    },
  );

  // The retried chunks replace their own plan entries; the chunks that had
  // succeeded keep their outcome untouched.
  const retriedByIndex = new Map(
    outcome.chunks.map((chunk) => [chunk.index, chunk]),
  );
  const chunks = saved.chunks.map(
    (chunk) => retriedByIndex.get(chunk.index) ?? chunk,
  );
  const failedPageRanges = failedRangesOf(chunks);

  // Every retried range failed again: keep the review the member already has.
  if (outcome.chunkRows.length === 0) {
    await db
      .update(pdfImportsTable)
      .set({
        status: "ready",
        chunks: { ...saved, chunks },
        result: { ...existing, failedPageRanges },
        error: null,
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

  const retried = mergeChunkRows(outcome.chunkRows);
  const fresh = excludeExistingWorks(
    existing.rows.map((row) => ({
      title: row.values.title,
      artistName: row.values.artistName,
      sourcePages: row.sourcePages,
    })),
    retried,
  );
  const adapted = adaptRows(fresh, catalogue);
  const offset = existing.rows.length;
  const added: PdfImportRow[] = adapted.rows.map((row, index) => ({
    rowId: `row-${offset + index}`,
    values: pdfArtworkReviewValuesSchema.parse({
      ...row,
      status: IMPORTED_WORK_STATUS,
    }),
    ...(row.sourcePages === undefined ? {} : { sourcePages: row.sourcePages }),
    ...(row.possibleDuplicate === true ? { possibleDuplicate: true } : {}),
    // Retry never re-links: the new row starts with no photos and the member
    // moves any candidate in from the tray, exactly like the first pass.
    photos: [],
  }));

  const skipped = new Set([
    ...existing.skippedFields,
    ...adapted.skippedFields,
  ]);
  const next: PdfImportResult = {
    ...existing,
    rows: [...existing.rows, ...added],
    skippedFields: ARTWORK_FIELD_KEYS.filter((field) => skipped.has(field)),
    failedPageRanges,
  };

  await db
    .update(pdfImportsTable)
    .set({
      status: "ready",
      chunks: { ...saved, chunks },
      result: next,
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
  if (event.action === "retry") {
    try {
      await retryPdfImportJob(event.jobId, deps);
    } catch (error) {
      // A retry must never sink a review that already has rows: fall back to
      // `ready` with the previous result and the unread ranges still named.
      console.error("[pdf-import] retry failed", error);
      await db
        .update(pdfImportsTable)
        .set({ status: "ready", updatedAt: new Date() })
        .where(
          and(
            eq(pdfImportsTable.id, event.jobId),
            eq(pdfImportsTable.status, "analyzing"),
          ),
        );
    }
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
