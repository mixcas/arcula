// The background analysis: the 20-page chunk plan, and the model call per
// chunk with its one repair retry and bounded transient backoff.
//
// The browser sends the transcript once; this module owns the windowing, so
// a client cannot choose a different chunk shape. Adjacent windows share one
// page (`1..20`, `20..39`, …): that overlap is what lets a work split across
// a boundary be merged rather than duplicated.
//
// Pure of Hono and of the database: the worker supplies the job row and
// persists the outcome. The model transport is injected, so the tests prove
// the boundaries, the repair and the retry without leaving the process.

import { z } from "zod";
import {
  pdfChunkSchema,
  pdfModelOutputSchema,
  pdfPageTextSchema,
  pdfScanRenderSchema,
  type PdfChunk,
  type PdfModelArtwork,
  type PdfScanRender,
} from "@arcula/shared";
import {
  OpenRouterError,
  type Complete,
  type CompletionMessage,
} from "./openRouter";
import {
  buildChunkMessages,
  buildRepairMessages,
  type ChunkScan,
} from "./prompt";

/** Pages per model call. */
const CHUNK_PAGES = 20;

/** Shared boundary page between adjacent chunks. */
const CHUNK_OVERLAP_PAGES = 1;

export interface ChunkPlanEntry {
  index: number;
  fromPage: number;
  toPage: number;
}

/**
 * The 1-based windows a page count produces. `20` is one chunk; `21` is
 * `1..20` then `20..21`; `40` is `1..20`, `20..39`, `39..40`.
 */
export function buildChunkPlan(pageCount: number): ChunkPlanEntry[] {
  if (!Number.isInteger(pageCount) || pageCount < 1) return [];
  const plan: ChunkPlanEntry[] = [];
  let fromPage = 1;
  let index = 0;
  for (;;) {
    const toPage = Math.min(fromPage + CHUNK_PAGES - 1, pageCount);
    plan.push({ index, fromPage, toPage });
    if (toPage >= pageCount) break;
    // The next window starts on this window's last page: the one-page
    // overlap the merge depends on.
    fromPage = toPage - (CHUNK_OVERLAP_PAGES - 1);
    index += 1;
  }
  return plan;
}

/**
 * What the `chunks` jsonb column holds: the file identity the create route
 * recorded, the transcript the browser sent, the positioned page text the
 * linker reads, the scanned pages it named (the page-number list and the
 * staged render each one reads from), the dropped-candidate count, and the
 * plan with each chunk's outcome. The read schema exposes the plan, the scans
 * and the dropped count; the transcript and boxes stay for a targeted retry
 * and for linking.
 */
export const pdfChunkStateSchema = z
  .object({
    /** The picked file's size, stored here so resume needs no migration. */
    fileSize: z.number().int().positive(),
    transcript: z.string().default(""),
    pageText: z.array(pdfPageTextSchema).optional(),
    scannedPages: z.array(z.number().int().min(1)).optional(),
    scans: z.array(pdfScanRenderSchema).default([]),
    droppedCandidateCount: z.number().int().min(0).default(0),
    chunks: z.array(pdfChunkSchema),
  })
  .strict();

export type PdfChunkState = z.infer<typeof pdfChunkStateSchema>;

export interface AnalyzeChunksDeps {
  complete: Complete;
  model: string;
  /** First backoff delay; doubles per transient attempt. `0` in tests. */
  retryDelayMs?: number;
  /** Total attempts for one request when it answers 429/5xx. */
  maxTransientAttempts?: number;
  /**
   * Read one staged page render. Injected for the same reason `complete` is:
   * the pure suite proves the message shape without storage, and the worker
   * supplies the real reader.
   */
  readScan?: (scan: PdfScanRender) => Promise<ChunkScan>;
}

export interface AnalyzeChunksInput {
  transcript: string;
  chunks: readonly ChunkPlanEntry[];
  /** The job's scanned page renders, in any order. */
  scans?: readonly PdfScanRender[];
  /**
   * Called after each chunk finishes, with the whole plan in which the
   * finished chunks carry their outcome and the rest are still `pending`.
   * The worker persists it so Review's "pages X–Y" advances while the batch
   * runs instead of waiting for every chunk.
   */
  onChunk?: (chunks: readonly PdfChunk[]) => Promise<void> | void;
}

export interface ChunkRows {
  index: number;
  fromPage: number;
  toPage: number;
  rows: PdfModelArtwork[];
}

export interface AnalyzeChunksOutcome {
  chunks: PdfChunk[];
  /** The succeeded chunks' rows, in plan order. */
  chunkRows: ChunkRows[];
}

const sleep = (ms: number): Promise<void> =>
  ms <= 0
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, ms));

const isTransient = (error: unknown): boolean =>
  error instanceof OpenRouterError &&
  (error.status === 429 || error.status >= 500);

/**
 * JSON, optionally inside the Markdown fence a model sometimes adds despite
 * `response_format`. Anything else is the repair retry's trigger.
 */
const parseJson = (content: string): unknown => {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
};

/**
 * The prompt says "omit absent/empty keys; never emit null, \"\" or \"N/A\"".
 * A model that breaks that rule should not sink the whole page window: drop
 * those values before validation, which is the same shape the rule asks for.
 * Unknown keys, bad types and invalid dates still fail and trigger the repair
 * retry; only the empty forms the prompt already forbids are removed.
 */
const EMPTY_MODEL_VALUES = new Set(["", "n/a", "null"]);

const withoutEmptyFields = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value;
  const cleaned: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field === null) continue;
    if (typeof field === "string") {
      const trimmed = field.trim();
      if (trimmed === "" || EMPTY_MODEL_VALUES.has(trimmed.toLowerCase())) {
        continue;
      }
      cleaned[key] = field;
      continue;
    }
    if (Array.isArray(field) && field.length === 0) continue;
    cleaned[key] = field;
  }
  return cleaned;
};

const withoutEmptyArtworks = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null) return value;
  const artworks = (value as { artworks?: unknown }).artworks;
  if (!Array.isArray(artworks)) return value;
  return {
    ...(value as Record<string, unknown>),
    artworks: artworks.map(withoutEmptyFields),
  };
};

const validationMessage = (error: unknown): string => {
  if (error instanceof z.ZodError) {
    return error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`)
      .join("; ");
  }
  return error instanceof Error ? error.message : "The response was not JSON";
};

/**
 * One chunk: send, validate, and on a parse/validation failure retry once
 * with the validator's complaint. A 429 or 5xx is retried with bounded
 * exponential backoff before it becomes the chunk's failure.
 */
async function analyzeChunk(
  deps: AnalyzeChunksDeps,
  input: {
    transcript: string;
    chunk: ChunkPlanEntry;
    scans?: readonly PdfScanRender[];
  },
): Promise<PdfModelArtwork[]> {
  const baseDelay = deps.retryDelayMs ?? 250;
  const maxAttempts = deps.maxTransientAttempts ?? 3;
  // Only the renders inside this window travel: a 150-page scanned document
  // would otherwise ship every page's bytes to every chunk.
  const inRange = (input.scans ?? []).filter(
    (scan) =>
      scan.page >= input.chunk.fromPage && scan.page <= input.chunk.toPage,
  );
  const pageScans: ChunkScan[] = [];
  if (deps.readScan !== undefined) {
    for (const scan of inRange) {
      pageScans.push(await deps.readScan(scan));
    }
  }
  let messages: CompletionMessage[] = buildChunkMessages({
    transcript: input.transcript,
    fromPage: input.chunk.fromPage,
    toPage: input.chunk.toPage,
    scans: pageScans,
  });
  let repaired = false;
  let transientAttempt = 0;

  for (;;) {
    let content: string;
    try {
      ({ content } = await deps.complete({
        model: deps.model,
        messages,
        reasoning_effort: "minimal",
        response_format: { type: "json_object" },
      }));
    } catch (error) {
      if (isTransient(error) && transientAttempt + 1 < maxAttempts) {
        transientAttempt += 1;
        await sleep(baseDelay * 2 ** (transientAttempt - 1));
        continue;
      }
      throw error;
    }

    try {
      return pdfModelOutputSchema.parse(
        withoutEmptyArtworks(parseJson(content)),
      ).artworks;
    } catch (error) {
      if (!repaired) {
        repaired = true;
        messages = buildRepairMessages(messages, validationMessage(error));
        continue;
      }
      throw error;
    }
  }
}

/**
 * Every chunk, in plan order. One failed chunk does not abort the rest: the
 * outcome carries each chunk's own status so the worker can still reach
 * Review with the succeeded pages and name the failed range.
 */
export async function analyzeChunks(
  deps: AnalyzeChunksDeps,
  input: AnalyzeChunksInput,
): Promise<AnalyzeChunksOutcome> {
  // The whole plan starts pending, so a progress write can name the next
  // unread window rather than only what has already finished.
  const chunks: PdfChunk[] = input.chunks.map((plan) => ({
    ...plan,
    status: "pending",
  }));
  const chunkRows: ChunkRows[] = [];

  for (let index = 0; index < input.chunks.length; index += 1) {
    const plan = input.chunks[index];
    if (plan === undefined) continue;
    try {
      const rows = await analyzeChunk(deps, {
        transcript: input.transcript,
        chunk: plan,
        scans: input.scans,
      });
      chunks[index] = { ...plan, status: "succeeded" };
      chunkRows.push({ ...plan, rows });
    } catch (error) {
      chunks[index] = {
        ...plan,
        status: "failed",
        error: error instanceof Error ? error.message : "The chunk failed",
      };
    }
    await input.onChunk?.(chunks);
  }

  return { chunks, chunkRows };
}
