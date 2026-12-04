// The shared artwork-row writers: the pieces a single-artwork save and the PDF
// import's confirmation both need.
//
// They live here rather than in the save route because a core may not import a
// route (apps/api/AGENTS.md). `artworkSequence.ts` keeps the sequences, the
// promotion order and the post-commit deletes; this module keeps the row
// upserts and the field mapping that must be identical on both paths.

import { inArray } from "drizzle-orm";
import {
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworks as artworksTable,
} from "@arcula/db";
import {
  UPDATABLE_TEXT_FIELDS,
  type ArtworkAvailability,
  type ArtworkStatus,
} from "@arcula/shared";
import type { CatalogueRow } from "./authorize";
import { db } from "./db";
import { ApiError } from "./errors";
import type { Tx } from "./http";
import { POPULATIONS, type PopulationKind } from "./media/populations";
import type { PromotedObject } from "./media/promote";

/**
 * Entry ids are primary keys across the whole table. The row upsert's
 * conflict branch sets only `order`/`name` — not `artworkId` — so reusing
 * an id that belongs to ANOTHER artwork would keep that artwork's row
 * instead of creating one. That is the silent drift this check exists to
 * prevent: refuse it, like the artworkId collision check on create.
 */
export async function assertEntriesFree(
  kind: PopulationKind,
  entryIds: string[],
): Promise<void> {
  if (entryIds.length === 0) return;
  const { population, table } = POPULATIONS[kind];
  const taken = await db
    .select({ id: table.id })
    .from(table)
    .where(inArray(table.id, entryIds));
  if (taken.length > 0) {
    throw new ApiError(
      "validation",
      `The entry id "${taken[0].id}" is already in use`,
      { fields: { [population]: "An entry id is already in use" } },
    );
  }
}

/**
 * Upsert one variant row: (parentId, key) is the primary key, which is
 * exactly what makes a re-save of the same entry a no-op on the rows.
 */
export async function upsertVariantRows(
  tx: Tx,
  parentKind: "photo" | "document",
  parentId: string,
  objects: PromotedObject[],
): Promise<void> {
  for (const object of objects) {
    await tx
      .insert(artworkPhotoVariantsTable)
      .values({
        parentKind,
        parentId,
        key: object.key,
        width: object.width,
        height: object.height,
        size: object.size,
        contentType: object.contentType,
      })
      .onConflictDoUpdate({
        target: [
          artworkPhotoVariantsTable.parentId,
          artworkPhotoVariantsTable.key,
        ],
        set: {
          width: object.width,
          height: object.height,
          size: object.size,
          contentType: object.contentType,
        },
      });
  }
}

type TextField = (typeof UPDATABLE_TEXT_FIELDS)[number];

/** The artwork fields both a save and a confirmation write. */
export type ArtworkRowValues = {
  title: string;
  artistName: string;
  status: ArtworkStatus;
  availability?: ArtworkAvailability | null;
} & Partial<Record<TextField, string | null>>;

/**
 * The insert a create writes, from whichever caller. `values` is already the
 * parsed payload on both paths, so this is the one place `artworkSchema`'s
 * shape becomes a row: the twelve text columns, the market state, the owner
 * mirror (ADR-0004) and the timestamps.
 *
 * `availability` is written as given; a save that offers none (or no market
 * state on its Kind) passes `null`.
 */
export const artworkInsertValues = ({
  catalogue,
  artworkId,
  values,
  now,
}: {
  catalogue: CatalogueRow;
  artworkId: string;
  values: ArtworkRowValues;
  now: Date;
}): typeof artworksTable.$inferInsert => {
  const insert: typeof artworksTable.$inferInsert = {
    id: artworkId,
    // The mirror of the catalogue's owner, not the session user: a
    // collaborator saves work into someone else's catalogue (ADR-0004).
    userId: catalogue.userId,
    catalogueId: catalogue.id,
    title: values.title,
    artistName: values.artistName,
    status: values.status,
    availability: values.availability ?? null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  for (const field of UPDATABLE_TEXT_FIELDS) {
    insert[field] = values[field] ?? null;
  }
  return insert;
};
