// The member routes of a Selection, against the real app and the real stack.
//
//   GET    /catalogues/{cid}/selections
//   POST   /catalogues/{cid}/selections
//   GET    /catalogues/{cid}/selections/{sid}
//   PATCH  /catalogues/{cid}/selections/{sid}
//   DELETE /catalogues/{cid}/selections/{sid}
//
// The ticket's slice is member-only: every route answers the source Catalogue's
// owner and collaborators, and a stranger gets the same not-found as a
// Selection that does not exist. The delete is the one write that must leave
// everything else alone — the works, their photos and the Catalogue itself.
//
// Works are written straight through drizzle: the curation routes are the next
// slice, and this file's subject is the envelope, the verdict and the
// count. Rows are never cleaned up (the suite's convention), so every fixture
// names its own catalogue.

import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
  artworks as artworksTable,
  catalogueCollaborators as collaboratorsTable,
  catalogues as cataloguesTable,
  selectionAccessGrants as selectionGrantsTable,
  selectionWorks as selectionWorksTable,
  selections as selectionsTable,
} from "@arcula/db";
import {
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_TERMS,
  selectionPageSchema,
  type Selection,
  type SelectionPage,
  type SelectionPageRow,
} from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeArtwork, makeCatalogue } from "./helpers/fixtures";

type Account = { email: string; cookies: string; userId: string };

let owner: Account;
let mate: Account;
let stranger: Account;
let cid = "";

const selectionsPath = (catalogueId: string) =>
  `/api/v1/catalogues/${catalogueId}/selections`;

const selectionPath = (catalogueId: string, selectionId: string) =>
  `${selectionsPath(catalogueId)}/${selectionId}`;

/** Create a Selection through the route and answer its wire document. */
async function createSelection(
  name: string,
  description?: string,
  account: Account = owner,
): Promise<Selection> {
  const res = await req("POST", selectionsPath(cid), {
    cookies: account.cookies,
    body: { name, description },
  });
  expect(res.status).toBe(201);
  return await json<Selection>(res);
}

/**
 * One photo row plus the Variants asked for, inserted straight through drizzle
 * as the media suites seed theirs. `order` defaults to the primary zero and the
 * default `square_sm` carries the content type the pipeline records for every
 * generated Variant.
 */
async function addCoverPhoto(
  artworkId: string,
  opts: {
    order?: number;
    variants?: Array<{
      key: "square_sm" | "medium";
      contentType: string | null;
    }>;
  } = {},
): Promise<string> {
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
}

/**
 * The expected proxy path, spelled out from the key algebra rather than rebuilt
 * with the production builder. The Catalogue's media namespace is its default
 * one here — the owner's id — because the suite's Catalogue is created without
 * a minted namespace.
 */
const squareSmOf = (artworkId: string, photoId: string): string =>
  `/api/v1/media?key=${encodeURIComponent(
    `artworks/${owner.userId}/${cid}/${artworkId}/photos/${photoId}_square_sm.webp`,
  )}`;

/** The list parsed with the shared schema, so a missing `coverUrls` fails here
 *  rather than at the card. */
const listPage = async (): Promise<SelectionPage> => {
  const res = await req("GET", selectionsPath(cid), {
    cookies: owner.cookies,
  });
  expect(res.status).toBe(200);
  return selectionPageSchema.parse(await json(res));
};

const coversOf = (page: SelectionPage, selectionId: string): string[] => {
  const row: SelectionPageRow | undefined = page.selections.find(
    (entry) => entry.id === selectionId,
  );
  if (row === undefined) throw new Error(`no list row for ${selectionId}`);
  return row.coverUrls;
};

beforeAll(async () => {
  owner = await freshUser("SelectionOwner");
  mate = await freshUser("SelectionMate");
  stranger = await freshUser("SelectionOther");

  // A private Catalogue: the Selection routes never consult its visibility —
  // they consult membership, which is what makes this the interesting parent.
  cid = await makeCatalogue(owner.userId, {
    isPublic: false,
    name: "Private Wall",
  });
  await db
    .insert(collaboratorsTable)
    .values({ catalogueId: cid, userId: mate.userId });
});

afterAll(closeDb);

describe("POST /catalogues/{cid}/selections", () => {
  it("creates a private Selection with a trimmed name and no empty description", async () => {
    const res = await req("POST", selectionsPath(cid), {
      cookies: owner.cookies,
      body: { name: "  Fair 2026  ", description: "   " },
    });
    expect(res.status).toBe(201);
    const selection = await json<Selection & Record<string, unknown>>(res);
    expect(selection).toMatchObject({
      catalogueId: cid,
      name: "Fair 2026",
      isPublic: false,
      isPasswordProtected: false,
    });
    expect(selection).not.toHaveProperty("description");
    expect(selection.createdAt).toEqual({
      seconds: expect.any(Number) as number,
      nanoseconds: expect.any(Number) as number,
    });
  });

  it("refuses a blank name", async () => {
    const res = await req("POST", selectionsPath(cid), {
      cookies: owner.cookies,
      body: { name: "   " },
    });
    expect(res.status).toBe(400);
    expect((await err(res)).fields?.name).toBe("Selection name is required");
  });

  it("lets a collaborator create one", async () => {
    const selection = await createSelection(
      "Shared Shortlist",
      undefined,
      mate,
    );
    expect(selection.catalogueId).toBe(cid);
    expect(selection.name).toBe("Shared Shortlist");
  });
});

describe("GET /catalogues/{cid}/selections", () => {
  it("lists the Catalogue's Selections by name, each with its live-work count", async () => {
    const selection = await createSelection("Counting Works");
    const published = await makeArtwork(owner.userId, cid);
    const draft = await makeArtwork(owner.userId, cid);
    const deleted = await makeArtwork(owner.userId, cid);
    await db
      .update(artworksTable)
      .set({ status: "draft" })
      .where(eq(artworksTable.id, draft));
    await db
      .update(artworksTable)
      .set({ deletedAt: new Date() })
      .where(eq(artworksTable.id, deleted));
    await db.insert(selectionWorksTable).values([
      { selectionId: selection.id, artworkId: published, position: 0 },
      { selectionId: selection.id, artworkId: draft, position: 1 },
      { selectionId: selection.id, artworkId: deleted, position: 2 },
    ]);

    const res = await req("GET", selectionsPath(cid), {
      cookies: owner.cookies,
    });
    expect(res.status).toBe(200);
    const page = await json<SelectionPage>(res);
    const row = page.selections.find((entry) => entry.id === selection.id);
    // A Draft is shown by a Selection, so it counts; a deleted work is not.
    expect(row?.workCount).toBe(2);
    const names = page.selections.map((entry) => entry.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("lets a collaborator read the list", async () => {
    const res = await req("GET", selectionsPath(cid), {
      cookies: mate.cookies,
    });
    expect(res.status).toBe(200);
  });

  describe("the cards' covers", () => {
    it("answers the curator's order, not the works' creation order", async () => {
      const selection = await createSelection("Covers Curated");
      const works: string[] = [];
      const photos: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        // Oldest first, so creation order is the exact reverse of the order the
        // curation rows below give them.
        const work = await makeArtwork(owner.userId, cid, {
          title: `Curated ${i}`,
          createdAt: new Date(`2026-02-0${i + 1}T10:00:00.000Z`),
        });
        works.push(work);
        photos.push(await addCoverPhoto(work));
      }
      await db.insert(selectionWorksTable).values(
        works.map((work, index) => ({
          selectionId: selection.id,
          artworkId: work,
          // The newest work is curated first, the oldest last, and the fifth
          // falls past the cap.
          position: works.length - 1 - index,
        })),
      );

      expect(coversOf(await listPage(), selection.id)).toEqual([
        squareSmOf(works[4], photos[4]),
        squareSmOf(works[3], photos[3]),
        squareSmOf(works[2], photos[2]),
        squareSmOf(works[1], photos[1]),
      ]);
    });

    it("caps the mosaic at four works", async () => {
      const selection = await createSelection("Covers Capped");
      const works: string[] = [];
      const photos: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        const work = await makeArtwork(owner.userId, cid, {
          title: `Capped ${i}`,
        });
        works.push(work);
        photos.push(await addCoverPhoto(work));
      }
      await db.insert(selectionWorksTable).values(
        works.map((work, index) => ({
          selectionId: selection.id,
          artworkId: work,
          position: index,
        })),
      );

      const covers = coversOf(await listPage(), selection.id);
      expect(covers).toHaveLength(4);
      expect(covers).toEqual([
        squareSmOf(works[0], photos[0]),
        squareSmOf(works[1], photos[1]),
        squareSmOf(works[2], photos[2]),
        squareSmOf(works[3], photos[3]),
      ]);
    });

    it("skips a deleted work, a photo-less work and a missing square_sm Variant, backfilling the four slots", async () => {
      const selection = await createSelection("Covers Backfill");
      // Three unusable candidates come first in the curation: a deleted work
      // that still has a photo, one with no photo, and one whose only Variant
      // is not `square_sm`.
      const deleted = await makeArtwork(owner.userId, cid, {
        title: "Deleted",
        deletedAt: new Date(),
      });
      const deletedPhoto = await addCoverPhoto(deleted);
      const noPhoto = await makeArtwork(owner.userId, cid, {
        title: "No Photo",
      });
      const mediumOnly = await makeArtwork(owner.userId, cid, {
        title: "Medium Only",
      });
      const mediumOnlyPhoto = await addCoverPhoto(mediumOnly, {
        variants: [{ key: "medium", contentType: "image/webp" }],
      });
      const usable: string[] = [];
      const usablePhotos: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const work = await makeArtwork(owner.userId, cid, {
          title: `Usable ${i}`,
        });
        usable.push(work);
        usablePhotos.push(await addCoverPhoto(work));
      }
      await db.insert(selectionWorksTable).values([
        { selectionId: selection.id, artworkId: deleted, position: 0 },
        { selectionId: selection.id, artworkId: noPhoto, position: 1 },
        { selectionId: selection.id, artworkId: mediumOnly, position: 2 },
        ...usable.map((work, index) => ({
          selectionId: selection.id,
          artworkId: work,
          position: index + 3,
        })),
      ]);

      const covers = coversOf(await listPage(), selection.id);
      expect(covers).toEqual(
        usable.map((work, index) => squareSmOf(work, usablePhotos[index])),
      );
      // The unusable candidates contribute no entry at all.
      expect(covers.join("")).not.toContain(deletedPhoto);
      expect(covers.join("")).not.toContain(noPhoto);
      expect(covers.join("")).not.toContain(mediumOnlyPhoto);
    });

    it("answers an empty array for every row, never a missing key", async () => {
      const withNoWork = await createSelection("Covers Nothing");
      const unusable = await createSelection("Covers Unusable");
      const work = await makeArtwork(owner.userId, cid, {
        title: "Photo-less",
      });
      await db
        .insert(selectionWorksTable)
        .values({ selectionId: unusable.id, artworkId: work, position: 0 });

      const page = await listPage();
      expect(coversOf(page, withNoWork.id)).toEqual([]);
      expect(coversOf(page, unusable.id)).toEqual([]);
    });

    it("serves the covers through the catalogue-scoped square_sm media route", async () => {
      const selection = await createSelection("Covers Route");
      const work = await makeArtwork(owner.userId, cid, {
        title: "Route Work",
      });
      const photo = await addCoverPhoto(work);
      await db
        .insert(selectionWorksTable)
        .values({ selectionId: selection.id, artworkId: work, position: 0 });

      const [coverUrl] = coversOf(await listPage(), selection.id);
      expect(coverUrl).toBe(squareSmOf(work, photo));
      const url = new URL(coverUrl, "http://localhost");
      expect(url.pathname).toBe("/api/v1/media");
      // Catalogue-scoped: the member list never needs the Selection's media
      // scope, so the URL names no Selection.
      expect(url.searchParams.get("selection")).toBeNull();
      expect(decodeURIComponent(url.searchParams.get("key")!)).toMatch(
        /_square_sm\.webp$/,
      );
      expect(coverUrl).not.toMatch(/^https?:/);
    });
  });
});

describe("GET /catalogues/{cid}/selections?q= — the list's search", () => {
  let accented: Selection;
  let described: Selection;

  beforeAll(async () => {
    accented = await createSelection("García Fair");
    await createSelection("Garcia Annex");
    // The description holds the only occurrence of both words below; a match
    // the list cannot show would read as a bug, so it must not be found.
    described = await createSelection("Photo archive", "garcía weather");
    await createSelection("Winter shortlist");
    await createSelection("Winter harbour");
  });

  const search = (query: string, account: Account = owner) =>
    req(
      "GET",
      `${selectionsPath(cid)}?${new URLSearchParams({ q: query }).toString()}`,
      { cookies: account.cookies },
    );

  const rowsFor = async (query: string): Promise<string[]> => {
    const res = await search(query);
    expect(res.status).toBe(200);
    const page = selectionPageSchema.parse(await json<unknown>(res));
    return page.selections.map((row) => row.name);
  };

  it("matches the name alone, ignoring case and accents", async () => {
    const found = await rowsFor("GARCIA");
    expect(found).toContain("García Fair");
    expect(found).toContain("Garcia Annex");
    expect(found).not.toContain("Photo archive");
    expect(accented.name).toBe("García Fair");
  });

  it("does not search the description", async () => {
    const found = await rowsFor("weather");
    expect(described.description).toBe("garcía weather");
    expect(found).toEqual([]);
  });

  it("requires every term, so a multi-word query narrows", async () => {
    expect(await rowsFor("winter short")).toEqual(["Winter shortlist"]);
    expect(await rowsFor("WINTER, Shortlist")).toEqual(["Winter shortlist"]);
  });

  it("treats an empty or whitespace-only q as no search", async () => {
    const absent = await json<SelectionPage>(
      await req("GET", selectionsPath(cid), { cookies: owner.cookies }),
    );
    const whole = absent.selections.map((row) => row.name);
    expect(await rowsFor("")).toEqual(whole);
    expect(await rowsFor("   ")).toEqual(whole);
    expect(whole).toContain("Winter harbour");
  });

  it("refuses a query past either cap, attributed to q", async () => {
    const tooLong = await search("a".repeat(MAX_SEARCH_QUERY_LENGTH + 1));
    expect(tooLong.status).toBe(400);
    const longBody = await err(tooLong);
    expect(longBody.code).toBe("validation");
    expect(longBody.fields?.q).toBe(
      `Search is limited to ${MAX_SEARCH_QUERY_LENGTH} characters`,
    );

    const tooMany = await search(
      Array.from({ length: MAX_SEARCH_TERMS + 1 }, (_, i) => `nope${i}`).join(
        " ",
      ),
    );
    expect(tooMany.status).toBe(400);
    const termsBody = await err(tooMany);
    expect(termsBody.code).toBe("validation");
    expect(termsBody.fields?.q).toBe(
      `Search is limited to ${MAX_SEARCH_TERMS} words`,
    );
  });

  it("accepts a query at either cap", async () => {
    const atLength = "a".repeat(MAX_SEARCH_QUERY_LENGTH);
    expect(await rowsFor(atLength)).toEqual([]);
    const atTerms = Array.from(
      { length: MAX_SEARCH_TERMS },
      (_, index) => `zz${index}`,
    ).join(" ");
    expect(await rowsFor(atTerms)).toEqual([]);
  });

  it("answers a stranger not-found regardless of the query", async () => {
    const overCap = Array.from(
      { length: MAX_SEARCH_TERMS + 1 },
      (_, index) => `nope${index}`,
    ).join(" ");
    for (const query of ["garcia", overCap]) {
      const res = await search(query, stranger);
      expect(res.status).toBe(404);
      expect((await err(res)).code).toBe("not-found");
    }
  });
});

describe("GET /catalogues/{cid}/selections/{sid}", () => {
  it("reads one Selection", async () => {
    const selection = await createSelection("Read Me");
    const res = await req("GET", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
    });
    expect(res.status).toBe(200);
    expect(await json<Selection>(res)).toMatchObject({
      id: selection.id,
      name: "Read Me",
      isPublic: false,
      isPasswordProtected: false,
    });
  });

  it("answers not-found for a Selection in another Catalogue", async () => {
    const otherCid = await makeCatalogue(owner.userId, { isPublic: false });
    const selection = await createSelection("Elsewhere");
    const res = await req("GET", selectionPath(otherCid, selection.id), {
      cookies: owner.cookies,
    });
    expect(res.status).toBe(404);
  });
});

describe("PATCH /catalogues/{cid}/selections/{sid}", () => {
  it("renames and describes, then clears the description with null", async () => {
    const selection = await createSelection("Before");
    const renamed = await req("PATCH", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
      body: { name: "  After  ", description: "  A shortlist.  " },
    });
    expect(renamed.status).toBe(200);
    expect(await json<Selection>(renamed)).toMatchObject({
      name: "After",
      description: "A shortlist.",
    });

    const cleared = await req("PATCH", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
      body: { description: null },
    });
    expect(cleared.status).toBe(200);
    expect(await json<Selection>(cleared)).not.toHaveProperty("description");
  });

  it("leaves the name alone when the patch does not name it", async () => {
    const selection = await createSelection("Stay");
    await req("PATCH", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
      body: { description: "Only this changes." },
    });
    const read = await req("GET", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
    });
    expect((await json<Selection>(read)).name).toBe("Stay");
  });

  it("refuses an empty name", async () => {
    const selection = await createSelection("No Blank Names");
    const res = await req("PATCH", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
      body: { name: "   " },
    });
    expect(res.status).toBe(400);
    expect((await err(res)).fields?.name).toBe("Selection name is required");
  });

  it("lets a collaborator write", async () => {
    const selection = await createSelection("Mate Edits");
    const res = await req("PATCH", selectionPath(cid, selection.id), {
      cookies: mate.cookies,
      body: { name: "Mate Renamed" },
    });
    expect(res.status).toBe(200);
    expect((await json<Selection>(res)).name).toBe("Mate Renamed");
  });
});

describe("a stranger", () => {
  it("gets not-found from every member route, before a body is parsed", async () => {
    const selection = await createSelection("Hidden");
    const attempts: Array<[string, string, unknown]> = [
      ["GET", selectionsPath(cid), undefined],
      ["POST", selectionsPath(cid), { name: "Sneaky" }],
      ["GET", selectionPath(cid, selection.id), undefined],
      // A malformed body proves the membership check comes first: the answer is
      // the refusal, not a 400 about the body.
      ["PATCH", selectionPath(cid, selection.id), { name: 42 }],
      ["DELETE", selectionPath(cid, selection.id), undefined],
    ];
    for (const [method, path, body] of attempts) {
      const res = await req(method, path, {
        cookies: stranger.cookies,
        body,
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it("gets not-found for a Catalogue it cannot see even with no Selection id", async () => {
    const selection = await createSelection("Also Hidden");
    const res = await req("GET", selectionPath(cid, selection.id), {
      cookies: stranger.cookies,
    });
    expect((await err(res)).code).toBe("not-found");
  });
});

describe("DELETE /catalogues/{cid}/selections/{sid}", () => {
  it("stamps the Selection, drops its grants and touches nothing else", async () => {
    const selection = await createSelection("Delete Me");
    const artworkId = await makeArtwork(owner.userId, cid);
    const photoId = uuid();
    await db.insert(selectionWorksTable).values({
      selectionId: selection.id,
      artworkId,
      position: 0,
    });
    await db.insert(artworkPhotosTable).values({
      id: photoId,
      artworkId,
      order: 0,
      name: "scan.jpg",
    });
    await db.insert(selectionGrantsTable).values({
      selectionId: selection.id,
      tokenHash: uuid(),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const res = await req("DELETE", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
    });
    expect(res.status).toBe(204);

    const [row] = await db
      .select()
      .from(selectionsTable)
      .where(eq(selectionsTable.id, selection.id));
    expect(row.deletedAt).not.toBeNull();

    const grants = await db
      .select()
      .from(selectionGrantsTable)
      .where(eq(selectionGrantsTable.selectionId, selection.id));
    expect(grants).toHaveLength(0);

    const [artwork] = await db
      .select()
      .from(artworksTable)
      .where(eq(artworksTable.id, artworkId));
    expect(artwork).toBeDefined();
    expect(artwork.deletedAt).toBeNull();

    const photos = await db
      .select()
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.id, photoId));
    expect(photos).toHaveLength(1);

    const [catalogue] = await db
      .select()
      .from(cataloguesTable)
      .where(
        and(eq(cataloguesTable.id, cid), isNull(cataloguesTable.deletedAt)),
      );
    expect(catalogue).toBeDefined();

    // The address is dead to every read and write.
    expect(
      (
        await req("GET", selectionPath(cid, selection.id), {
          cookies: owner.cookies,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await req("DELETE", selectionPath(cid, selection.id), {
          cookies: owner.cookies,
        })
      ).status,
    ).toBe(404);
  });

  it("is the only way a Selection leaves the list", async () => {
    const selection = await createSelection("Leaves Soon");
    await req("DELETE", selectionPath(cid, selection.id), {
      cookies: owner.cookies,
    });
    const page = await json<SelectionPage>(
      await req("GET", selectionsPath(cid), { cookies: owner.cookies }),
    );
    expect(page.selections.map((row) => row.id)).not.toContain(selection.id);
  });
});
