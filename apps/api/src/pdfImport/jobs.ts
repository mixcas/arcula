// The PDF import's write cores: create a job, start analysis, start confirm.
//
// Every core takes a user id and imports no Hono type (apps/api/AGENTS.md),
// so the routes own the session, the status code and the envelope. The same
// membership verdict every write uses is asked first, and a `:jobId` that
// belongs to another account — or another catalogue — folds to the same
// not-found a missing job answers.
//
// The row is the durable state both background actions resume from: analysis
// writes the transcript and chunk plan before dispatch, and confirm writes
// the minted artwork ids before dispatch so a retry inserts nothing twice.

import { and, eq, gt, notInArray } from "drizzle-orm";
import { pdfImports as pdfImportsTable } from "@arcula/db";
import {
  MAX_ARTWORK_PHOTOS,
  MINTED_ID_RE,
  artworkSchema,
  pdfCandidateSchema,
  pdfImportResultSchema,
  type PdfImportAnalyzePayload,
  type PdfImportConfirmPayload,
  type PdfImportCreatePayload,
} from "@arcula/shared";
import { z } from "zod";
import { memberCatalogueFor } from "../authorize";
import { db } from "../db";
import { ApiError } from "../errors";
import { mintId } from "../ids";
import type { CatalogueRow } from "../serialize";
import { buildChunkPlan, pdfChunkStateSchema } from "./analyze";
import { claimPdfAnalysis } from "./quota";

export type PdfImportRow = typeof pdfImportsTable.$inferSelect;

export interface MemberPdfImport {
  catalogue: CatalogueRow;
  job: PdfImportRow;
}

const DAY_MS = 86_400_000;

/**
 * The membership verdict, then the job. A job that names another uploader or
 * another Catalogue is the same `not-found` as an id that does not exist, so
 * one collaborator cannot probe another's staged import.
 */
export async function memberPdfImportFor(
  userId: string,
  catalogueId: string,
  jobId: string,
): Promise<MemberPdfImport> {
  const catalogue = await memberCatalogueFor(userId, catalogueId);
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  if (!job || job.userId !== userId || job.catalogueId !== catalogue.id) {
    throw new ApiError("not-found", "The import does not exist");
  }
  // The job's seven-day clock is checked where it matters (analyze/confirm);
  // a read still answers an expired row so the member can see why.
  return { catalogue, job };
}

export const assertPdfImportNotExpired = (
  job: PdfImportRow,
  now: Date,
): void => {
  if (job.expiresAt.getTime() <= now.getTime()) {
    throw new ApiError(
      "conflict",
      "This import has expired. Start a new one from the PDF.",
    );
  }
};

/**
 * The caller's one unfinished job in this Catalogue, or `null`.
 *
 * This is the single definition of "active": `POST …/import/pdf` refuses a
 * second job from it and `GET …/active` answers from it, so the Resume prompt
 * and the one-at-a-time guard cannot drift. A job is unfinished while it is
 * neither terminal (`imported`, `failed`, `discarded`) nor past its seven-day
 * clock.
 *
 * An expired row is deliberately left as it is — terminal-but-expired, not
 * lazily rewritten to `discarded`: the job read still answers the row, so the
 * browser can explain why Resume is unavailable, and DELETE can still clear it
 * (the uploader may discard an expired job).
 */
export async function findActivePdfImport(
  userId: string,
  catalogueId: string,
  now: Date = new Date(),
): Promise<PdfImportRow | null> {
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(
      and(
        eq(pdfImportsTable.userId, userId),
        eq(pdfImportsTable.catalogueId, catalogueId),
        notInArray(pdfImportsTable.status, ["imported", "failed", "discarded"]),
        gt(pdfImportsTable.expiresAt, now),
      ),
    );
  return job ?? null;
}

/**
 * POST `…/import/pdf`. The id is minted here; the browser stages candidates
 * under it after this answer. The seven-day expiry is written once, at
 * create, and never extended.
 */
export async function createPdfImport(
  userId: string,
  catalogueId: string,
  payload: PdfImportCreatePayload,
  now: Date = new Date(),
): Promise<PdfImportRow> {
  const catalogue = await memberCatalogueFor(userId, catalogueId);

  if ((await findActivePdfImport(userId, catalogue.id, now)) !== null) {
    throw new ApiError(
      "conflict",
      "An import is already in progress for this catalogue. Resume or discard it first.",
    );
  }

  const id = mintId();
  const expiresAt = new Date(now.getTime() + 7 * DAY_MS);
  await db.insert(pdfImportsTable).values({
    id,
    userId,
    catalogueId: catalogue.id,
    fileName: payload.fileName,
    pageCount: payload.pageCount,
    status: "uploading",
    // The file identity lives in the chunk state so resuming needs no column
    // and no migration: name + size + page count must all match.
    chunks: {
      fileSize: payload.fileSize,
      transcript: "",
      chunks: [],
    } satisfies {
      fileSize: number;
      transcript: string;
      chunks: unknown[];
    },
    candidates: payload.candidates,
    createdAt: now,
    updatedAt: now,
    expiresAt,
  });
  return await readJobOrThrow(id);
}

export async function readJobOrThrow(jobId: string): Promise<PdfImportRow> {
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  if (!job) throw new ApiError("internal", "The import row disappeared");
  return job;
}

/**
 * POST `…/analyze`. Claims one of the day's analyses, writes the transcript
 * and the server-owned 20-page plan, and flips the row to `analyzing`. The
 * route dispatches after this returns.
 */
export async function startPdfImportAnalysis(
  userId: string,
  catalogueId: string,
  jobId: string,
  payload: PdfImportAnalyzePayload,
  loaded?: MemberPdfImport,
  now: Date = new Date(),
): Promise<PdfImportRow> {
  const { job } =
    loaded ?? (await memberPdfImportFor(userId, catalogueId, jobId));
  if (job.status !== "uploading") {
    throw new ApiError(
      "conflict",
      "This import has already started or finished analysing",
    );
  }
  assertPdfImportNotExpired(job, now);

  // The quota is claimed before any state changes, so a refusal leaves the
  // job exactly as it was.
  await claimPdfAnalysis(userId, now);

  const plan = buildChunkPlan(job.pageCount).map((chunk) => ({
    ...chunk,
    status: "pending" as const,
  }));
  // The create route wrote the file identity; carry it forward rather than
  // asking `analyze` to repeat a fact it was not given.
  const stored = pdfChunkStateSchema.parse(job.chunks);
  const state = pdfChunkStateSchema.parse({
    ...stored,
    transcript: payload.transcript,
    pageText: payload.pageText,
    scannedPages: payload.scannedPages,
    scans: payload.scannedPageRenders,
    droppedCandidateCount: payload.droppedCandidateCount,
    chunks: plan,
  });

  await db
    .update(pdfImportsTable)
    .set({
      status: "analyzing",
      chunks: state,
      candidates: payload.candidates,
      error: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(pdfImportsTable.id, job.id),
        eq(pdfImportsTable.userId, userId),
        eq(pdfImportsTable.status, "uploading"),
      ),
    );
  return await readJobOrThrow(job.id);
}

/**
 * POST `…/retry`. Requeues only the chunks that failed, and claims no quota:
 * a retry of pages already paid for is not a second import. The row must be
 * `ready` with at least one failed range — the banner's own data is the gate —
 * and the stored plan must still name a failed chunk to re-run.
 */
export async function startPdfImportRetry(
  userId: string,
  catalogueId: string,
  jobId: string,
  loaded?: MemberPdfImport,
  now: Date = new Date(),
): Promise<PdfImportRow> {
  const { job } =
    loaded ?? (await memberPdfImportFor(userId, catalogueId, jobId));
  assertPdfImportNotExpired(job, now);
  if (job.status !== "ready") {
    throw new ApiError("conflict", "This import is not ready to be retried");
  }

  const result = pdfImportResultSchema.safeParse(job.result);
  if (!result.success || result.data.failedPageRanges.length === 0) {
    throw new ApiError("conflict", "This import has no failed pages to retry");
  }
  const state = pdfChunkStateSchema.safeParse(job.chunks);
  if (!state.success) {
    throw new ApiError(
      "internal",
      "The saved transcript and chunk plan are malformed",
    );
  }
  if (!state.data.chunks.some((chunk) => chunk.status === "failed")) {
    throw new ApiError("conflict", "This import has no failed pages to retry");
  }

  await db
    .update(pdfImportsTable)
    .set({ status: "analyzing", error: null, updatedAt: now })
    .where(
      and(
        eq(pdfImportsTable.id, job.id),
        eq(pdfImportsTable.userId, userId),
        eq(pdfImportsTable.status, "ready"),
      ),
    );
  return await readJobOrThrow(job.id);
}

/**
 * The confirm payload as the row stores it: one artwork id per row, minted
 * once, so a worker retry replays the same ids instead of minting new ones.
 *
 * The photos are resolved here from the job's candidates: the wire carries
 * only entry ids, and the stored payload carries the name the `artwork_photos`
 * row records. Resolving against the candidate set is also the gate that
 * keeps a forged id — a page render or a review thumbnail — out of promotion.
 */
export const pdfConfirmPayloadSchema = z
  .object({
    rows: z.array(
      z
        .object({
          artworkId: z.string().regex(MINTED_ID_RE, "Invalid artwork id"),
          values: artworkSchema,
          photos: z
            .array(
              z
                .object({
                  entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
                  name: z.string().trim().min(1),
                })
                .strict(),
            )
            .max(MAX_ARTWORK_PHOTOS)
            .default([]),
        })
        .strict(),
    ),
  })
  .strict();

export type PdfConfirmPayload = z.infer<typeof pdfConfirmPayloadSchema>;

/**
 * POST `…/confirm`. Validates every row against the same `artworkSchema` as
 * a save, resolves each assigned candidate's name, mints the destination
 * artwork ids, saves the payload and flips the row to `confirming`.
 */
export async function startPdfImportConfirm(
  userId: string,
  catalogueId: string,
  jobId: string,
  payload: PdfImportConfirmPayload,
  loaded?: MemberPdfImport,
  now: Date = new Date(),
): Promise<PdfImportRow> {
  const { job } =
    loaded ?? (await memberPdfImportFor(userId, catalogueId, jobId));
  if (job.status !== "ready") {
    throw new ApiError("conflict", "This import is not ready to be confirmed");
  }
  assertPdfImportNotExpired(job, now);

  const candidates = pdfCandidateSchema.array().safeParse(job.candidates);
  if (!candidates.success) {
    throw new ApiError(
      "internal",
      "The import's candidate photos are malformed",
    );
  }
  const candidateNames = new Map(
    candidates.data.map((candidate) => [candidate.entryId, candidate.name]),
  );
  // A textless page's render is a staged entry too: the member may move it
  // into a row by hand, and it takes the readable name Review shows. It is
  // never auto-assigned — the linker only ever sees `candidates`.
  const chunkState = pdfChunkStateSchema.safeParse(job.chunks);
  const scanNames = new Map(
    (chunkState.success ? chunkState.data.scans : []).map((scan) => [
      scan.entryId,
      `Page ${scan.page} scan`,
    ]),
  );

  const confirmPayload: PdfConfirmPayload = {
    rows: payload.rows.map((row) => ({
      artworkId: mintId(),
      // `artworkSchema` ignores the review-only keys (`rowId`, `photos`,
      // `sourcePages`) and defaults the batch status to Published.
      values: artworkSchema.parse(row),
      photos: row.photos.map((photo) => {
        const name =
          candidateNames.get(photo.entryId) ?? scanNames.get(photo.entryId);
        if (name === undefined) {
          throw new ApiError(
            "validation",
            "A photo is not a candidate or a scanned page of this import",
            {
              fields: {
                rows: "A photo is not a candidate or a scanned page of this import",
              },
            },
          );
        }
        return { entryId: photo.entryId, name };
      }),
    })),
  };
  const state = pdfConfirmPayloadSchema.parse(confirmPayload);

  await db
    .update(pdfImportsTable)
    .set({
      status: "confirming",
      confirmPayload: state,
      confirmProgress: {
        completed: 0,
        total: state.rows.length,
        inserted: 0,
        rejected: 0,
      },
      error: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(pdfImportsTable.id, job.id),
        eq(pdfImportsTable.userId, userId),
        eq(pdfImportsTable.status, "ready"),
      ),
    );
  return await readJobOrThrow(job.id);
}
