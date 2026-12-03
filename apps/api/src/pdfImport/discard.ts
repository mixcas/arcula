// Discarding an unfinished PDF import: terminal state, then the sweep.
//
// The row is never deleted. Two facts need it after the member has moved on:
// the 20-analyses-a-day quota counts every job created today, and the
// seven-day `expiresAt` is the staging lifecycle's own clock — so a discard
// must not become a free quota reset or an early expiry. `discarded` is the
// whole durable change; the job's staged objects are the only thing removed.
//
// The sweep is the job's own prefix (`staging/{uploader}/{catalogue}/{job}/`),
// never the catalogue's: a sibling import's candidates and an artwork's unsaved
// photo share the uploader and Catalogue but not the job id.

import { and, eq, notInArray } from "drizzle-orm";
import { pdfImports as pdfImportsTable } from "@arcula/db";
import { db } from "../db";
import { ApiError } from "../errors";
import { stagedJobPrefix } from "../media/keys";
import { deleteObject, listObjects } from "../storage";
import {
  memberPdfImportFor,
  readJobOrThrow,
  type MemberPdfImport,
  type PdfImportRow,
} from "./jobs";

/**
 * DELETE `…/import/pdf/:jobId`.
 *
 * A job whose work a worker is already writing is refused with a conflict
 * (`confirming`), as is one that has landed (`imported`); every other state —
 * uploading, analyzing, ready, failed, an already-discarded retry and an
 * expired row — is discardable. The status write is conditional so a worker
 * that moves the job to `confirming` between the read and the write wins and
 * the discard answers the conflict instead of clobbering it.
 *
 * The sweep runs after the status write and is idempotent: a retried DELETE
 * re-lists the same prefix. A failed sweep is logged, not turned into an
 * error: the row is already terminal, and the member's next maintenance sweep
 * (which now treats the job as dead) finishes the cleanup.
 */
export async function discardPdfImport(
  userId: string,
  catalogueId: string,
  jobId: string,
  loaded?: MemberPdfImport,
  now: Date = new Date(),
): Promise<PdfImportRow> {
  const { job } =
    loaded ?? (await memberPdfImportFor(userId, catalogueId, jobId));
  if (job.status === "imported" || job.status === "confirming") {
    throw new ApiError(
      "conflict",
      job.status === "imported"
        ? "This import has already been imported"
        : "This import is being confirmed and cannot be discarded",
    );
  }

  if (job.status !== "discarded") {
    await db
      .update(pdfImportsTable)
      .set({ status: "discarded", updatedAt: now })
      .where(
        and(
          eq(pdfImportsTable.id, job.id),
          eq(pdfImportsTable.userId, userId),
          eq(pdfImportsTable.catalogueId, catalogueId),
          notInArray(pdfImportsTable.status, ["imported", "confirming"]),
        ),
      );
    const updated = await readJobOrThrow(job.id);
    if (updated.status !== "discarded") {
      // A worker reached `confirming` or `imported` between the read and the
      // write; it owns the job now.
      throw new ApiError(
        "conflict",
        "This import is being confirmed and cannot be discarded",
      );
    }
  }

  try {
    const keys = await listObjects(
      stagedJobPrefix(job.userId, job.catalogueId, job.id),
    );
    for (const key of keys) {
      await deleteObject(key);
    }
  } catch (error) {
    console.error("[pdf-import] discard sweep failed", error);
  }

  return await readJobOrThrow(job.id);
}
