// The dashboard list's derived covers: up to four authenticated media URLs,
// newest Artwork first, each the primary (`order = 0`) photo's `square_sm`
// Variant. Nothing is stored, so every rule below is pinned against a fresh
// list read over the real Postgres.
//
// The selection rule is "the four most recently created live Artworks whose
// primary photo has a usable `square_sm` Variant, skipping unusable candidates
// so older works backfill". That means the suite has to pin: newest not
// earliest, the `id` tie-break, drafts in, deleted out, the primary photo only,
// backfill past a photo-less work, past a missing Variant and past a Variant
// whose content type names no photo object (a document PDF included), a
// shorter array when fewer than
// four survive, an empty array when none does, the URL shape, and the contract
// staying off the public list, the single read and the MCP summary.
//
// Photos and variants are inserted straight through drizzle, the way the media
// suites seed their rows: this suite is about the list read choosing among
// them, not about the upload pipeline.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
  catalogueCollaborators as collaboratorsTable,
} from "@arcula/db";
import {
  catalogueDashboardReadSchema,
  type CatalogueDashboardRead,
} from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { dispatchTool } from "../src/mcp/dispatcher";
import { freshUser, json, req, uuid } from "./helpers/api";
import { makeArtwork, makeCatalogue } from "./helpers/fixtures";

let owner: { cookies: string; userId: string; email: string };

/** Each fixture catalogue's fixed media namespace, so the expected key names
 *  the namespace the row actually carries rather than the owner's id by luck. */
const namespaces = new Map<string, string>();

const catalogues = {
  ordered: "",
  tie: "",
  draft: "",
  deleted: "",
  primary: "",
  backfillNoPhoto: "",
  backfillUnusable: "",
  missingVariant: "",
  none: "",
};

/** The `ordered` catalogue's five works, oldest first; only the newest four
 *  answer, newest first. */
const orderedWorks: string[] = [];
const orderedPhotos: string[] = [];

/** The `primary` catalogue: one work, an order-0 and an order-1 photo. */
let primaryWork = "";
let primaryPhoto = "";
let siblingPhoto = "";

/** The tie catalogue: equal `createdAt`, the higher id must come first. */
/** The tie catalogue: eight works sharing `createdAt`, inserted with ascending
 *  ids, so the id-descending order the contract promises is the reverse of
 *  insertion order. More than four candidates forces a real sort. */
const tieWorkIds: string[] = [];
const tiePhotoIds: string[] = [];

let draftWork = "";
let draftPhoto = "";
let publishedWork = "";
let publishedPhoto = "";

let deletedWork = "";
let liveWork = "";
let livePhoto = "";

/** Backfill past photo-less works: two without a photo, two older with one. */
let newerWithoutPhoto = "";
let anotherWithoutPhoto = "";
const backfillWorkIds: string[] = [];
let backfillPhotoA = "";
let backfillPhotoB = "";

/** Backfill past unusable Variants: four recent works with a malformed
 *  `square_sm` Variant, two older works with a usable one. */
const usableWorkIds: string[] = [];
const usablePhotoIds: string[] = [];

/** Backfill past a missing `square_sm` Variant: the newest work has only the
 *  `medium` Variant. */
let mediumOnlyWork = "";
let mediumOnlyPhoto = "";
const missingVariantWorkIds: string[] = [];
const missingVariantPhotoIds: string[] = [];

/**
 * The expected proxy path, spelled out from the key algebra rather than rebuilt
 * with the production builder: a changed variant, photo, artwork or namespace
 * has to move this string.
 */
const squareSmOf = (
  catalogueId: string,
  artworkId: string,
  photoId: string,
): string =>
  `/api/v1/media?key=${encodeURIComponent(
    `artworks/${namespaces.get(catalogueId)!}/${catalogueId}/${artworkId}/photos/${photoId}_square_sm.webp`,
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

/** One photo row plus the Variants asked for. `order` defaults to the primary
 *  zero; the default content type is the one the pipeline records for every
 *  generated Variant. */
const addPhoto = async (
  artworkId: string,
  opts: {
    order?: number;
    variants?: Array<{
      key: "square_sm" | "medium";
      contentType: string | null;
    }>;
  } = {},
): Promise<string> => {
  const photoId = uuid();
  await db.insert(artworkPhotosTable).values({
    id: photoId,
    artworkId,
    order: opts.order ?? 0,
    name: `${photoId}.jpg`,
  });
  const variants = opts.variants ?? [
    { key: "square_sm" as const, contentType: "image/webp" },
  ];
  for (const variant of variants) {
    await db.insert(artworkPhotoVariantsTable).values({
      parentKind: "photo",
      parentId: photoId,
      key: variant.key,
      width: 400,
      height: 400,
      size: 12_000,
      contentType: variant.contentType,
    });
  }
  return photoId;
};

beforeAll(async () => {
  owner = await freshUser("Covers");

  // Newest four, not earliest: five live works, one usable primary photo each.
  // This catalogue is public, so it is also the surface the "stays plain" case
  // reads through the anonymous route.
  catalogues.ordered = await makeCoverCatalogue("Aaa Ordered Covers", true);
  for (let i = 0; i < 5; i += 1) {
    const work = await makeArtwork(owner.userId, catalogues.ordered, {
      title: `Ordered ${i}`,
      createdAt: new Date(`2026-01-0${i + 1}T10:00:00.000Z`),
    });
    orderedWorks.push(work);
    orderedPhotos.push(await addPhoto(work));
  }

  // Equal creation time sorts by id descending. Eight works share one stamp
  // and are inserted with ascending ids, so an `ORDER BY createdAt DESC` with
  // no id tie-break answers the oldest ids (or dissolves into whatever order
  // the sort happened to produce) instead of the newest four. A group larger
  // than the four covers forces a real sort rather than a stable two-row case.
  catalogues.tie = await makeCoverCatalogue("Bbb Tie Covers");
  const tieBase = uuid().slice(0, 24);
  const tiedAt = new Date("2026-01-01T10:00:00.000Z");
  for (let i = 1; i <= 8; i += 1) {
    const work = await makeArtwork(owner.userId, catalogues.tie, {
      id: `${tieBase}${i.toString(16).padStart(8, "0")}`,
      title: `Tie ${i}`,
      createdAt: tiedAt,
    });
    tieWorkIds.push(work);
    tiePhotoIds.push(await addPhoto(work));
  }

  // A draft is live for the dashboard: it is the newest work and supplies the
  // first cover.
  catalogues.draft = await makeCoverCatalogue("Ccc Draft Covers");
  draftWork = await makeArtwork(owner.userId, catalogues.draft, {
    title: "Draft With Photo",
    status: "draft",
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  draftPhoto = await addPhoto(draftWork);
  publishedWork = await makeArtwork(owner.userId, catalogues.draft, {
    title: "Published With Photo",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  publishedPhoto = await addPhoto(publishedWork);

  // A deleted work never contributes, even when it is the most recent.
  catalogues.deleted = await makeCoverCatalogue("Ddd Deleted Covers");
  deletedWork = await makeArtwork(owner.userId, catalogues.deleted, {
    title: "Deleted With Photo",
    deletedAt: new Date("2026-01-03T10:00:00.000Z"),
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
  });
  await addPhoto(deletedWork);
  liveWork = await makeArtwork(owner.userId, catalogues.deleted, {
    title: "Live With Photo",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  livePhoto = await addPhoto(liveWork);

  // Only the primary photo counts: the sibling's own `square_sm` Variant must
  // never surface.
  catalogues.primary = await makeCoverCatalogue("Eee Primary Only");
  primaryWork = await makeArtwork(owner.userId, catalogues.primary, {
    title: "Two Photos",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  primaryPhoto = await addPhoto(primaryWork);
  siblingPhoto = await addPhoto(primaryWork, { order: 1 });

  // A work with no photo is skipped in favour of the next recent work, and the
  // four is not cut short: two newer works have no photo, two older ones do.
  catalogues.backfillNoPhoto = await makeCoverCatalogue(
    "Fff Backfill No Photo",
  );
  newerWithoutPhoto = await makeArtwork(
    owner.userId,
    catalogues.backfillNoPhoto,
    { title: "No Photo Newest", createdAt: new Date("2026-01-04T10:00:00Z") },
  );
  anotherWithoutPhoto = await makeArtwork(
    owner.userId,
    catalogues.backfillNoPhoto,
    { title: "No Photo Next", createdAt: new Date("2026-01-03T10:00:00Z") },
  );
  const backfillWorkA = await makeArtwork(
    owner.userId,
    catalogues.backfillNoPhoto,
    {
      title: "Old Has Photo A",
      createdAt: new Date("2026-01-02T10:00:00Z"),
    },
  );
  backfillWorkIds[0] = backfillWorkA;
  backfillPhotoA = await addPhoto(backfillWorkA);
  const backfillWorkB = await makeArtwork(
    owner.userId,
    catalogues.backfillNoPhoto,
    {
      title: "Old Has Photo B",
      createdAt: new Date("2026-01-01T10:00:00Z"),
    },
  );
  backfillWorkIds[1] = backfillWorkB;
  backfillPhotoB = await addPhoto(backfillWorkB);

  // The newest four primaries carry a `square_sm` Variant whose content type
  // names no photo object — null, a type the map never admits, and a document
  // PDF, which names an object but not a photo one. The two older works are
  // usable. If the unusable rows were ranked before being discarded, the
  // window would be spent on them and the backfill would come up empty; if a
  // document type were admitted, its `.pdf` cover would lead the array.
  catalogues.backfillUnusable = await makeCoverCatalogue(
    "Ggg Backfill Unusable",
  );
  const unusableTypes = [null, "image/gif", "application/pdf", null];
  for (let i = 0; i < 4; i += 1) {
    const work = await makeArtwork(owner.userId, catalogues.backfillUnusable, {
      title: `Unusable ${i}`,
      createdAt: new Date(`2026-01-1${i + 4}T10:00:00.000Z`),
    });
    await addPhoto(work, {
      variants: [
        {
          key: "square_sm",
          contentType: unusableTypes[i],
        },
      ],
    });
  }
  const usableWorkA = await makeArtwork(
    owner.userId,
    catalogues.backfillUnusable,
    { title: "Usable A", createdAt: new Date("2026-01-02T10:00:00Z") },
  );
  const usableWorkB = await makeArtwork(
    owner.userId,
    catalogues.backfillUnusable,
    { title: "Usable B", createdAt: new Date("2026-01-01T10:00:00Z") },
  );
  usableWorkIds[0] = usableWorkA;
  usableWorkIds[1] = usableWorkB;
  usablePhotoIds[0] = await addPhoto(usableWorkA);
  usablePhotoIds[1] = await addPhoto(usableWorkB);

  // The newest work's primary photo has only the `medium` Variant. It must not
  // decide the array: the older works' `square_sm` photos backfill.
  catalogues.missingVariant = await makeCoverCatalogue("Hhh Missing Square Sm");
  mediumOnlyWork = await makeArtwork(owner.userId, catalogues.missingVariant, {
    title: "Medium Only",
    createdAt: new Date("2026-01-03T10:00:00Z"),
  });
  mediumOnlyPhoto = await addPhoto(mediumOnlyWork, {
    variants: [{ key: "medium", contentType: "image/webp" }],
  });
  missingVariantWorkIds[0] = await makeArtwork(
    owner.userId,
    catalogues.missingVariant,
    { title: "Has Square Sm A", createdAt: new Date("2026-01-02T10:00:00Z") },
  );
  missingVariantWorkIds[1] = await makeArtwork(
    owner.userId,
    catalogues.missingVariant,
    { title: "Has Square Sm B", createdAt: new Date("2026-01-01T10:00:00Z") },
  );
  missingVariantPhotoIds[0] = await addPhoto(missingVariantWorkIds[0]);
  missingVariantPhotoIds[1] = await addPhoto(missingVariantWorkIds[1]);

  // No usable candidate at all: an empty array, present on the row.
  catalogues.none = await makeCoverCatalogue("Iii No Covers");
  await makeArtwork(owner.userId, catalogues.none, {
    title: "Live Without Photo",
    createdAt: new Date("2026-01-01T10:00:00Z"),
  });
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

describe("GET /catalogues — the dashboard covers", () => {
  it("answers the four newest live works, newest first, not the earliest", async () => {
    const row = rowFor(await listRows(), catalogues.ordered);
    expect(row.coverUrls).toEqual([
      squareSmOf(catalogues.ordered, orderedWorks[4], orderedPhotos[4]),
      squareSmOf(catalogues.ordered, orderedWorks[3], orderedPhotos[3]),
      squareSmOf(catalogues.ordered, orderedWorks[2], orderedPhotos[2]),
      squareSmOf(catalogues.ordered, orderedWorks[1], orderedPhotos[1]),
    ]);
  });

  it("breaks equal creation times by Artwork id descending", async () => {
    const row = rowFor(await listRows(), catalogues.tie);
    // The four largest ids in the eight-work tie group, descending. Without
    // the id tie-break the sort answers the ascending, insertion-order ids.
    expect(row.coverUrls).toEqual([
      squareSmOf(catalogues.tie, tieWorkIds[7], tiePhotoIds[7]),
      squareSmOf(catalogues.tie, tieWorkIds[6], tiePhotoIds[6]),
      squareSmOf(catalogues.tie, tieWorkIds[5], tiePhotoIds[5]),
      squareSmOf(catalogues.tie, tieWorkIds[4], tiePhotoIds[4]),
    ]);
  });

  it("gives a collaborator the same ordered covers on the shared catalogue", async () => {
    // Story 6: a shared Catalogue's card is as recognisable as an owned one.
    // The `tie` catalogue is private and owned by `owner`, so only the
    // membership row puts it on the collaborator's dashboard.
    const mate = await freshUser("CoversCollaborator");
    await db.insert(collaboratorsTable).values({
      catalogueId: catalogues.tie,
      userId: mate.userId,
    });

    const res = await req("GET", "/api/v1/catalogues", {
      cookies: mate.cookies,
    });
    expect(res.status).toBe(200);
    const rows = catalogueDashboardReadSchema.array().parse(await json(res));
    const row = rowFor(rows, catalogues.tie);
    expect(row.role).toBe("collaborator");
    expect(row.coverUrls).toEqual(
      rowFor(await listRows(), catalogues.tie).coverUrls,
    );
    expect(row.coverUrls).toHaveLength(4);
  });

  it("counts the draft as live and puts its photo first", async () => {
    const row = rowFor(await listRows(), catalogues.draft);
    // The count includes the draft (the dashboard is the member's view) and
    // the draft's newer photo leads the covers.
    expect(row.artworkCount).toBe(2);
    expect(row.coverUrls).toEqual([
      squareSmOf(catalogues.draft, draftWork, draftPhoto),
      squareSmOf(catalogues.draft, publishedWork, publishedPhoto),
    ]);
  });

  it("never takes a deleted work's photo", async () => {
    const row = rowFor(await listRows(), catalogues.deleted);
    expect(row.coverUrls).toEqual([
      squareSmOf(catalogues.deleted, liveWork, livePhoto),
    ]);
  });

  it("uses only the primary order-0 photo, never an order-1 sibling", async () => {
    const row = rowFor(await listRows(), catalogues.primary);
    expect(row.coverUrls).toEqual([
      squareSmOf(catalogues.primary, primaryWork, primaryPhoto),
    ]);
    expect(row.coverUrls).not.toContain(
      squareSmOf(catalogues.primary, primaryWork, siblingPhoto),
    );
  });

  it("skips photo-less works and backfills from older ones", async () => {
    const row = rowFor(await listRows(), catalogues.backfillNoPhoto);
    expect(row.coverUrls).toHaveLength(2);
    expect(row.coverUrls[0]).toBe(
      squareSmOf(
        catalogues.backfillNoPhoto,
        backfillWorkIds[0],
        backfillPhotoA,
      ),
    );
    expect(row.coverUrls[1]).toBe(
      squareSmOf(
        catalogues.backfillNoPhoto,
        backfillWorkIds[1],
        backfillPhotoB,
      ),
    );
    // The photo-less works contribute no entry at all.
    expect(row.coverUrls.join("")).not.toContain(newerWithoutPhoto);
    expect(row.coverUrls.join("")).not.toContain(anotherWithoutPhoto);
  });

  it("skips unusable Variants and backfills from the two older usable works", async () => {
    const row = rowFor(await listRows(), catalogues.backfillUnusable);
    // Four newer works have a Variant whose content type names no photo
    // object; the two older usable photos are what remain, and the window must
    // not have been spent on the unusable rows.
    expect(row.coverUrls).toEqual([
      squareSmOf(
        catalogues.backfillUnusable,
        usableWorkIds[0],
        usablePhotoIds[0],
      ),
      squareSmOf(
        catalogues.backfillUnusable,
        usableWorkIds[1],
        usablePhotoIds[1],
      ),
    ]);
  });

  it("skips a primary photo with no square_sm Variant and backfills", async () => {
    const row = rowFor(await listRows(), catalogues.missingVariant);
    expect(row.coverUrls).toEqual([
      squareSmOf(
        catalogues.missingVariant,
        missingVariantWorkIds[0],
        missingVariantPhotoIds[0],
      ),
      squareSmOf(
        catalogues.missingVariant,
        missingVariantWorkIds[1],
        missingVariantPhotoIds[1],
      ),
    ]);
    // The medium-only photo is not promoted under a square_sm key.
    expect(row.coverUrls.join("")).not.toContain(mediumOnlyPhoto);
  });

  it("emits an empty array, never a missing key, when nothing is usable", async () => {
    const row = rowFor(await listRows(), catalogues.none);
    expect(row.coverUrls).toEqual([]);
  });

  it("never carries the retired single cover on any row", async () => {
    const res = await req("GET", "/api/v1/catalogues", {
      cookies: owner.cookies,
    });
    expect(res.status).toBe(200);
    const rows = await json<Record<string, unknown>[]>(res);
    expect(rows.length).toBeGreaterThan(0);
    // Read raw, not through the schema: zod strips unknown keys, so a parsed
    // row could never show a retired field the server still sent. Array-ness
    // needs no separate check here — `listRows` parses every row with the
    // schema that requires the array.
    for (const row of rows) {
      expect(row).not.toHaveProperty("coverUrl");
    }
  });

  it("serves every cover through the authenticated square_sm media route", async () => {
    const row = rowFor(await listRows(), catalogues.ordered);
    for (const coverUrl of row.coverUrls) {
      const url = new URL(coverUrl, "http://localhost");
      expect(url.pathname).toBe("/api/v1/media");
      expect(url.searchParams.get("selection")).toBeNull();
      expect(decodeURIComponent(url.searchParams.get("key")!)).toMatch(
        /_square_sm\.webp$/,
      );
      expect(coverUrl).not.toMatch(/^https?:/);
      expect(coverUrl).not.toContain("_medium");
    }
  });

  it("keeps the covers off the public list, the single read and the MCP summary", async () => {
    const publicRows = await json<Record<string, unknown>[]>(
      await req("GET", "/api/v1/catalogues"),
    );
    const publicRow = publicRows.find(
      (candidate) => candidate.id === catalogues.ordered,
    );
    expect(publicRow).toBeDefined();
    expect(publicRow).not.toHaveProperty("coverUrl");
    expect(publicRow).not.toHaveProperty("coverUrls");

    const single = await json<Record<string, unknown>>(
      await req("GET", `/api/v1/catalogues/${catalogues.ordered}`),
    );
    expect(single).not.toHaveProperty("coverUrl");
    expect(single).not.toHaveProperty("coverUrls");

    const summary = (await dispatchTool({
      userId: owner.userId,
      name: "list_catalogues",
      args: {},
    })) as {
      catalogues: Array<Record<string, unknown>>;
    };
    const listed = summary.catalogues.find(
      (candidate) => candidate.id === catalogues.ordered,
    );
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty("coverUrl");
    expect(listed).not.toHaveProperty("coverUrls");
  });
});
