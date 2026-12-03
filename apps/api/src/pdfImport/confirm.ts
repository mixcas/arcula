// The background confirmation: write the reviewed rows as Published works and
// promote the photos kept for each one.
//
// The route already validated the batch and saved the minted artwork ids and
// the resolved photo names in `confirmPayload`; this worker replays that
// payload, so a retry after a crash inserts each row once. Progress is written
// per row, which is what the SPA polls (`completed / total`).
//
// A row's objects and rows commit together. The S3 copies cannot roll back
// with Postgres, so a failed row may leave final objects with no row — the
// accepted orphan residual the ordinary save also has — but it never leaves a
// committed artwork whose photos are missing.
//
// Photos are **regenerated**: the browser's review thumbnail is staged under a
// real variant key (`square_sm`), so copying staged variants would promote it
// as the authoritative photo. `regenerateVariants` ignores the staged
// variants entirely and rebuilds the six WebP variants from the original.
//
// Ownership follows ADR-0004: every imported work belongs to the Catalogue's
// owner, not to the collaborator who ran the import. The status is always
// `IMPORTED_WORK_STATUS` (`published`), whatever the payload says.

import { eq, inArray } from "drizzle-orm";
import {
  artworkPhotos as artworkPhotosTable,
  artworks as artworksTable,
  pdfImports as pdfImportsTable,
} from "@arcula/db";
import { IMPORTED_WORK_STATUS, UPDATABLE_TEXT_FIELDS } from "@arcula/shared";
import { loadCatalogue } from "../authorize";
import { db } from "../db";
import { safeTx } from "../http";
import { mediaNamespaceOf, stagedJobPrefix } from "../media/keys";
import { promoteEntry } from "../media/promote";
import { deleteObject, listObjects } from "../storage";
import { assertEntriesFree, upsertVariantRows } from "../routes/artworkSave";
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

/** Confirm the job's saved rows, promoting each row's photos, then sweep the
 *  job's staging prefix and stamp `importedAt`. */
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

  const catalogue = await loadCatalogue(job.catalogueId);
  if (catalogue === null) {
    await markFailed(job, "The target catalogue no longer exists", now);
    return;
  }
  const owner = catalogue.userId;
  const namespaceId = mediaNamespaceOf(catalogue);

  const ids = rows.map((row) => row.artworkId);
  const existing = new Set(
    (
      await db
        .select({ id: artworksTable.id })
        .from(artworksTable)
        .where(inArray(artworksTable.id, ids))
    ).map((row) => row.id),
  );

  // A retry skips rows already recorded, so only the not-yet-written rows'
  // photos need the global uniqueness check.
  const newPhotoIds = rows
    .filter((row) => !existing.has(row.artworkId))
    .flatMap((row) => row.photos.map((photo) => photo.entryId));
  try {
    await assertEntriesFree("photo", newPhotoIds);
  } catch (error) {
    await markFailed(
      job,
      error instanceof Error ? error.message : "A photo id is already in use",
      now,
    );
    return;
  }

  let completed = 0;
  let rejected = 0;
  for (const row of rows) {
    if (!existing.has(row.artworkId)) {
      try {
        await safeTx(async (tx) => {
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
          await tx
            .insert(artworksTable)
            .values(insert)
            .onConflictDoNothing({ target: artworksTable.id });

          // Array position is the order, and the first photo is primary.
          for (let index = 0; index < row.photos.length; index += 1) {
            const photo = row.photos[index];
            const promoted = await promoteEntry({
              population: "photo",
              namespaceId,
              uploaderId: job.userId,
              catalogueId: job.catalogueId,
              artworkId: row.artworkId,
              // Candidates are staged under the job, not under the artwork.
              stagedArtworkId: job.id,
              entryId: photo.entryId,
              // Never copy the browser's review thumbnail as a final variant.
              regenerateVariants: true,
            });
            await upsertVariantRows(tx, "photo", photo.entryId, [
              promoted.original,
              ...promoted.variants,
            ]);
            await tx.insert(artworkPhotosTable).values({
              id: photo.entryId,
              artworkId: row.artworkId,
              order: index,
              name: photo.name,
            });
          }
        });
      } catch {
        rejected += 1;
      }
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

  // The whole job prefix goes: promoted originals, thumbnails, page renders
  // and every candidate the member left in the tray. A failed sweep leaves
  // the job `confirming` so a retry can finish it; re-promoting is safe.
  try {
    const keys = await listObjects(
      stagedJobPrefix(job.userId, job.catalogueId, job.id),
    );
    for (const key of keys) {
      await deleteObject(key);
    }
  } catch (error) {
    console.error("[pdf-import] staging sweep failed", error);
    return;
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
