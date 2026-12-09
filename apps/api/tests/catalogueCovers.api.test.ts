// The dashboard list's derived cover: the order-0 photo of the earliest-created
// live Artwork that has one, at the `medium` variant, served through the
// authenticated media route. Nothing is stored, so every rule below is pinned
// against a fresh list read over the real Postgres: earliest not newest, drafts
// included, deleted works excluded, a photo-less work skipped, an earliest
// photo with no usable `medium` variant exercising the monogram rather than
// promoting a later work, and the key absent when no live work has a usable
// photo.
//
// Photos and variants are inserted straight through drizzle, the way the media
// suites seed their rows: this suite is about the list read choosing among
// them, not about the upload pipeline.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
} from "@arcula/db";
import {
  catalogueDashboardReadSchema,
  type CatalogueDashboardRead,
} from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { freshUser, json, req, uuid } from "./helpers/api";
import { makeArtwork, makeCatalogue } from "./helpers/fixtures";

let owner: { cookies: string; userId: string; email: string };

/** Each fixture catalogue's fixed media namespace, so the expected key names
 *  the namespace the row actually carries rather than the owner's id by luck. */
const namespaces = new Map<string, string>();

const catalogues = {
  earliest: "",
  draft: "",
  deleted: "",
  skipped: "",
  photoLess: "",
  malformed: "",
  missingVariant: "",
};

const works = {
  earliest: "",
  draft: "",
  deleted: "",
  liveAfterDeleted: "",
  skippedWithPhoto: "",
  photoLessDeleted: "",
  malformed: "",
  missingVariant: "",
  liveAfterMissingVariant: "",
};

const photos = {
  earliest: "",
  draft: "",
  liveAfterDeleted: "",
  skipped: "",
};

/**
 * The expected object key and proxy path, spelled out from the key algebra
 * rather than rebuilt with the production builder: a changed variant, photo,
 * artwork or namespace has to move this string.
 */
const coverOf = (
  catalogueId: string,
  artworkId: string,
  photoId: string,
): string =>
  `/api/v1/media?key=${encodeURIComponent(
    `artworks/${namespaces.get(catalogueId)!}/${catalogueId}/${artworkId}/photos/${photoId}_medium.webp`,
  )}`;

const makeCoverCatalogue = async (
  name: string,
  isPublic = false,
): Promise<string> => {
  const namespaceId = uuid();
  const id = await makeCatalogue(owner.userId, {
    name,
    isPublic,
    mediaNamespaceId: namespaceId,
  });
  namespaces.set(id, namespaceId);
  return id;
};

/** One photo row plus its `medium` variant. `order` defaults to the primary
 *  zero; a null content type is stored exactly as asked. */
const addPhoto = async (
  artworkId: string,
  opts: {
    order?: number;
    contentType?: string | null;
    withMedium?: boolean;
  } = {},
): Promise<string> => {
  const photoId = uuid();
  await db.insert(artworkPhotosTable).values({
    id: photoId,
    artworkId,
    order: opts.order ?? 0,
    name: `${photoId}.jpg`,
  });
  if (opts.withMedium !== false) {
    await db.insert(artworkPhotoVariantsTable).values({
      parentKind: "photo",
      parentId: photoId,
      key: "medium",
      width: 800,
      height: 600,
      size: 48_000,
      contentType:
        opts.contentType === undefined ? "image/webp" : opts.contentType,
    });
  }
  return photoId;
};

beforeAll(async () => {
  owner = await freshUser("Covers");

  // Earliest vs newest: the earliest live work's order-0 photo is the cover,
  // even though a newer work also has one. The earliest work carries a second,
  // order-1 photo with its own medium variant, so "order 0" is a real choice.
  // This is the public fixture the "single read stays plain" case reads.
  catalogues.earliest = await makeCoverCatalogue("Aaa Earliest Cover", true);
  works.earliest = await makeArtwork(owner.userId, catalogues.earliest, {
    title: "Earliest",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  photos.earliest = await addPhoto(works.earliest);
  await addPhoto(works.earliest, { order: 1 });
  const newerWork = await makeArtwork(owner.userId, catalogues.earliest, {
    title: "Newer",
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  await addPhoto(newerWork);

  // A draft is live for the dashboard: its photo can be the cover.
  catalogues.draft = await makeCoverCatalogue("Bbb Draft Cover");
  works.draft = await makeArtwork(owner.userId, catalogues.draft, {
    title: "Draft With Photo",
    status: "draft",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  photos.draft = await addPhoto(works.draft);

  // A deleted work's photo never contributes: the later live work supplies it.
  catalogues.deleted = await makeCoverCatalogue("Ccc Deleted Cover");
  works.deleted = await makeArtwork(owner.userId, catalogues.deleted, {
    title: "Deleted With Photo",
    deletedAt: new Date("2026-01-03T10:00:00.000Z"),
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  await addPhoto(works.deleted);
  works.liveAfterDeleted = await makeArtwork(owner.userId, catalogues.deleted, {
    title: "Live After Deleted",
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  photos.liveAfterDeleted = await addPhoto(works.liveAfterDeleted);

  // A photo-less work is skipped in favour of the next live work with one.
  catalogues.skipped = await makeCoverCatalogue("Ddd Skipped Cover");
  await makeArtwork(owner.userId, catalogues.skipped, {
    title: "No Photo",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  works.skippedWithPhoto = await makeArtwork(owner.userId, catalogues.skipped, {
    title: "Has Photo",
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  photos.skipped = await addPhoto(works.skippedWithPhoto);

  // No live photo at all: one live work without one, and the only photo on a
  // deleted work. The cover key must be absent, not a broken URL.
  catalogues.photoLess = await makeCoverCatalogue("Eee No Live Photo");
  await makeArtwork(owner.userId, catalogues.photoLess, {
    title: "Live Without Photo",
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  works.photoLessDeleted = await makeArtwork(
    owner.userId,
    catalogues.photoLess,
    {
      title: "Deleted With The Only Photo",
      deletedAt: new Date("2026-01-03T10:00:00.000Z"),
      createdAt: new Date("2026-01-01T10:00:00.000Z"),
    },
  );
  await addPhoto(works.photoLessDeleted);

  // A recorded medium variant with no content type cannot name an object. The
  // cover is omitted rather than a broken URL, and the row is not a 500.
  catalogues.malformed = await makeCoverCatalogue("Fff Malformed Variant");
  works.malformed = await makeArtwork(owner.userId, catalogues.malformed, {
    title: "Null Content Type",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  await addPhoto(works.malformed, { contentType: null });

  // The earliest live work has an order-0 photo but no `medium` variant. The
  // later work's valid cover must not be promoted: the catalogue falls back to
  // its monogram, because the earliest work with a photo decides it.
  catalogues.missingVariant = await makeCoverCatalogue(
    "Ggg Missing Medium Variant",
  );
  works.missingVariant = await makeArtwork(
    owner.userId,
    catalogues.missingVariant,
    {
      title: "Earliest Without Medium",
      createdAt: new Date("2026-01-01T10:00:00.000Z"),
    },
  );
  await addPhoto(works.missingVariant, { withMedium: false });
  works.liveAfterMissingVariant = await makeArtwork(
    owner.userId,
    catalogues.missingVariant,
    {
      title: "Later With Medium",
      createdAt: new Date("2026-01-02T10:00:00.000Z"),
    },
  );
  await addPhoto(works.liveAfterMissingVariant);
});

afterAll(async () => {
  await closeDb();
});

const listRows = async (): Promise<CatalogueDashboardRead[]> => {
  const res = await req("GET", "/api/v1/catalogues", {
    cookies: owner.cookies,
  });
  expect(res.status).toBe(200);
  // The response parses with the shared dashboard schema, so a cover the
  // reader cannot parse fails here rather than at the card.
  return catalogueDashboardReadSchema.array().parse(await json(res));
};

const rowFor = (
  rows: CatalogueDashboardRead[],
  catalogueId: string,
): CatalogueDashboardRead => {
  const row = rows.find((candidate) => candidate.id === catalogueId);
  if (row === undefined) throw new Error(`no list row for ${catalogueId}`);
  return row;
};

describe("GET /catalogues — the dashboard cover", () => {
  it("answers the order-0 photo of the earliest-created live work, not the newest", async () => {
    const row = rowFor(await listRows(), catalogues.earliest);
    expect(row.coverUrl).toBe(
      coverOf(catalogues.earliest, works.earliest, photos.earliest),
    );
  });

  it("serves it through the authenticated medium route, never a public object URL", async () => {
    const row = rowFor(await listRows(), catalogues.earliest);
    const url = new URL(row.coverUrl!, "http://localhost");
    expect(url.pathname).toBe("/api/v1/media");
    expect(url.searchParams.get("selection")).toBeNull();
    expect(row.coverUrl).not.toMatch(/^https?:/);
  });

  it("lets a draft supply the cover", async () => {
    const row = rowFor(await listRows(), catalogues.draft);
    expect(row.coverUrl).toBe(
      coverOf(catalogues.draft, works.draft, photos.draft),
    );
  });

  it("never takes a deleted work's photo", async () => {
    const row = rowFor(await listRows(), catalogues.deleted);
    // The deleted work is the earliest and has a photo; the later live work
    // is the one that answers.
    expect(row.coverUrl).toBe(
      coverOf(
        catalogues.deleted,
        works.liveAfterDeleted,
        photos.liveAfterDeleted,
      ),
    );
  });

  it("skips a photo-less work for the next live work with a photo", async () => {
    const row = rowFor(await listRows(), catalogues.skipped);
    expect(row.coverUrl).toBe(
      coverOf(catalogues.skipped, works.skippedWithPhoto, photos.skipped),
    );
  });

  it("omits the key when no live work has a photo", async () => {
    const row = rowFor(await listRows(), catalogues.photoLess);
    expect(row).not.toHaveProperty("coverUrl");
  });

  it("omits the key rather than emit a URL when the variant has no content type", async () => {
    const row = rowFor(await listRows(), catalogues.malformed);
    expect(row).not.toHaveProperty("coverUrl");
  });

  it("omits the key rather than promote a later cover when the earliest photo has no medium variant", async () => {
    const row = rowFor(await listRows(), catalogues.missingVariant);
    expect(row).not.toHaveProperty("coverUrl");
  });

  it("keeps the cover off the public list and the single catalogue read", async () => {
    const publicRows = await json<Record<string, unknown>[]>(
      await req("GET", "/api/v1/catalogues"),
    );
    const publicRow = publicRows.find(
      (candidate) => candidate.id === catalogues.earliest,
    );
    expect(publicRow).toBeDefined();
    expect("coverUrl" in publicRow!).toBe(false);

    const single = await json<Record<string, unknown>>(
      await req("GET", `/api/v1/catalogues/${catalogues.earliest}`),
    );
    expect("coverUrl" in single).toBe(false);
  });
});
