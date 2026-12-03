// The background confirmation: write the reviewed rows as Published works.
//
// The route already validated the batch and saved the minted artwork ids in
// `confirmPayload`; this worker replays that payload, so a retry after a
// crash inserts each row once. Progress is written per row, which is what the
// SPA polls (`completed / total`).
//
// Ownership follows ADR-0004: every imported work belongs to the Catalogue's
// owner, not to the collaborator who ran the import. The status is always
// `IMPORTED_WORK_STATUS` (`published`), whatever the payload says.

import { eq, inArray } from "drizzle-orm";
import {
  artworks as artworksTable,
  catalogues as cataloguesTable,
  pdfImports as pdfImportsTable,
} from "@arcula/db";
import { IMPORTED_WORK_STATUS, UPDATABLE_TEXT_FIELDS } from "@arcula/shared";
import { db } from "../db";
import { pdfConfirmPayloadSchema, type PdfImportRow } from "./jobs";

const progressOf = (
  completed: number,
  total: number,
  rejected: number,
): {
  completed: number;
  total: number;
  inserted: number;
  rejected: number;
} => ({
  completed,
  total,
  inserted: completed - rejected,
  rejected,
});

/** Confirm the job's saved rows, updating progress after each one. */
export async function confirmPdfImport(
  jobId: string,
  now: Date = new Date(),
): Promise<void> {
  const [job] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  if (!job || job.status !== "confirming") return;

  const parsed = pdfConfirmPayloadSchema.safeParse(job.confirmPayload);
  if (!parsed.success) {
    await markFailed(job, "The saved confirmation payload is malformed", now);
    return;
  }
  const rows = parsed.data.rows;
  const total = rows.length;

  const owner = await catalogueOwnerOf(job.catalogueId);
  if (owner === null) {
    await markFailed(job, "The target catalogue no longer exists", now);
    return;
  }

  const ids = rows.map((row) => row.artworkId);
  const existing = new Set(
    (
      await db
        .select({ id: artworksTable.id })
        .from(artworksTable)
        .where(inArray(artworksTable.id, ids))
    ).map((row) => row.id),
  );

  let completed = 0;
  let rejected = 0;
  for (const row of rows) {
    try {
      if (!existing.has(row.artworkId)) {
        const values = row.values;
        const insert: typeof artworksTable.$inferInsert = {
          id: row.artworkId,
          // The mirror of the catalogue's owner (ADR-0004).
          userId: owner,
          catalogueId: job.catalogueId,
          title: values.title,
          artistName: values.artistName,
          status: IMPORTED_WORK_STATUS,
          availability: values.availability ?? null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        for (const field of UPDATABLE_TEXT_FIELDS) {
          insert[field] = values[field] ?? null;
        }
        await db
          .insert(artworksTable)
          .values(insert)
          .onConflictDoNothing({ target: artworksTable.id });
      }
    } catch {
      rejected += 1;
    }
    completed += 1;
    await db
      .update(pdfImportsTable)
      .set({
        confirmProgress: progressOf(completed, total, rejected),
        updatedAt: now,
      })
      .where(eq(pdfImportsTable.id, jobId));
  }

  await db
    .update(pdfImportsTable)
    .set({
      status: "imported",
      importedAt: now,
      updatedAt: now,
      confirmProgress: progressOf(total, total, rejected),
    })
    .where(eq(pdfImportsTable.id, jobId));
}

async function catalogueOwnerOf(catalogueId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: cataloguesTable.userId })
    .from(cataloguesTable)
    .where(eq(cataloguesTable.id, catalogueId));
  return row?.userId ?? null;
}

async function markFailed(
  job: PdfImportRow,
  message: string,
  now: Date,
): Promise<void> {
  await db
    .update(pdfImportsTable)
    .set({ status: "failed", error: message, updatedAt: now })
    .where(eq(pdfImportsTable.id, job.id));
}
