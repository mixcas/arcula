// The photo reservation and completion tools at the dispatcher seam: a
// verified user id and an argument bag in, an upload target or the work as it
// now reads out.
//
// The bytes take the real hop: `start_photo_upload` answers a presigned URL,
// the suite PUTs to it with exactly the headers it answered, and
// `complete_photo_upload` validates the stored object through the same media
// cores the routes use. Asserting the order, the Variants and the staged
// cleanup here is what proves completion is the save path, not a second one.
//
// The reservation is unmetered; completion spends one write. The membership
// verdict is the app's own: a Collaborator writes, a non-member does not.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworkPhotos as artworkPhotosTable,
  artworks as artworksTable,
  catalogueCollaborators as collaboratorsTable,
} from "@arcula/db";
import {
  MAX_ARTWORK_PHOTOS,
  MAX_IMAGE_BYTES,
  type ArtworkRead,
  type MediaPresignResponse,
} from "@arcula/shared";
import { eq } from "drizzle-orm";
import { AGENT_WRITE_CAPACITY } from "../src/agentLimiter";
import { discardMediaFor, processMediaFor } from "../src/artworkMedia";
import { closeDb, db } from "../src/db";
import { ApiError } from "../src/errors";
import { dispatchTool } from "../src/mcp/dispatcher";
import { tools } from "../src/mcp/registry";
import { appendPhotoFor } from "../src/photoAppend";
import {
  finalPhotoPrefix,
  stagedArtworkPrefix,
  stagedOriginalPrefix,
} from "../src/media/keys";
import { listObjects } from "../src/storage";
import { freshUser, json, req, uuid } from "./helpers/api";
import {
  makeArtwork,
  makeCatalogue,
  makeJpeg,
  stagePhoto,
} from "./helpers/fixtures";

const call = async (
  userId: string,
  name: string,
  args: unknown,
): Promise<unknown> => dispatchTool({ userId, name, args });

const start = async (
  userId: string,
  catalogueId: string,
  artworkId: string,
  contentType: string,
  size: number,
): Promise<MediaPresignResponse> =>
  (await call(userId, "start_photo_upload", {
    catalogueId,
    artworkId,
    contentType,
    size,
  })) as MediaPresignResponse;

const complete = async (
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  name?: string,
): Promise<ArtworkRead> =>
  (await call(userId, "complete_photo_upload", {
    catalogueId,
    artworkId,
    entryId,
    ...(name === undefined ? {} : { name }),
  })) as ArtworkRead;

/** The real direct hop: a `fetch` PUT to the presigned URL. */
const put = async (
  target: MediaPresignResponse,
  bytes: Uint8Array<ArrayBuffer>,
  headers?: Record<string, string>,
): Promise<number> => {
  const res = await fetch(target.uploadUrl, {
    method: target.method,
    headers: headers ?? target.headers,
    body: bytes,
  });
  return res.status;
};

/** Reserve, PUT and complete one photo; answer the entry id and the work. */
const attach = async (
  userId: string,
  catalogueId: string,
  artworkId: string,
  bytes: Uint8Array<ArrayBuffer>,
  name?: string,
): Promise<{ entryId: string; artwork: ArtworkRead }> => {
  const target = await start(
    userId,
    catalogueId,
    artworkId,
    "image/jpeg",
    bytes.length,
  );
  expect(await put(target, bytes)).toBe(200);
  const artwork = await complete(
    userId,
    catalogueId,
    artworkId,
    target.entryId,
    name,
  );
  return { entryId: target.entryId, artwork };
};

/** Rows written straight through drizzle: the cap cases need a full sequence
 *  without ten uploads. Only ids and order matter to the cap. */
async function insertPhotoRows(
  artworkId: string,
  count: number,
  startOrder = 0,
): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const order = startOrder + index;
    const id = uuid();
    ids.push(id);
    await db
      .insert(artworkPhotosTable)
      .values({ id, artworkId, order, name: `${order}.jpg` });
  }
  return ids;
}

const photoCount = async (artworkId: string): Promise<number> =>
  (
    await db
      .select({ id: artworkPhotosTable.id })
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.artworkId, artworkId))
  ).length;

const fieldsOf = (error: ApiError): Record<string, string> =>
  (error.details as { fields?: Record<string, string> } | undefined)?.fields ??
  {};

let owner: { email: string; cookies: string; userId: string };
let collaborator: { email: string; cookies: string; userId: string };
let stranger: { email: string; cookies: string; userId: string };

let ownedId = "";
let sharedId = "";

beforeAll(async () => {
  owner = await freshUser("PhotoOwner");
  collaborator = await freshUser("PhotoCollaborator");
  stranger = await freshUser("PhotoStranger");
  ownedId = await makeCatalogue(owner.userId, { name: "Photo Owned" });
  sharedId = await makeCatalogue(owner.userId, { name: "Photo Shared" });
  await db
    .insert(collaboratorsTable)
    .values({ catalogueId: sharedId, userId: collaborator.userId });
});

afterAll(async () => {
  await closeDb();
});

describe("start_photo_upload", () => {
  it("reserves one staged original with only the content type signed, a live expiry and a usable URL", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const bytes = await makeJpeg(400, 300);

    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );

    expect(target.entryId).toMatch(/^[A-Za-z0-9]{1,64}$/);
    expect(target.method).toBe("PUT");
    // The display name is completion's argument, not a signed header: the
    // agent has exactly one header to send.
    expect(target.headers).toEqual({ "content-type": "image/jpeg" });
    expect(target.headers).not.toHaveProperty("x-amz-meta-name");
    expect(
      new URL(target.uploadUrl).searchParams
        .get("X-Amz-SignedHeaders")
        ?.split(";"),
    ).not.toContain("x-amz-meta-name");
    expect(new Date(target.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // The URL is a live upload target, not a shape that merely looks right.
    expect(await put(target, bytes)).toBe(200);
    expect(
      await listObjects(
        stagedOriginalPrefix(owner.userId, ownedId, artworkId, target.entryId),
      ),
    ).toHaveLength(1);
  });

  it("checks the ten-photo cap before minting or presigning", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await insertPhotoRows(artworkId, MAX_ARTWORK_PHOTOS);

    const refusal = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      400,
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("photos");
    // Refused before the URL existed: nothing was staged under the work.
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
  });
});

describe("complete_photo_upload", () => {
  it("appends the photo last, records its six WebP Variants and answers the work as it now reads", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const first = await attach(
      owner.userId,
      ownedId,
      artworkId,
      await makeJpeg(120, 90),
      "first.jpg",
    );
    const second = await attach(
      owner.userId,
      ownedId,
      artworkId,
      await makeJpeg(140, 100),
      "second.jpg",
    );

    const third = await attach(
      owner.userId,
      ownedId,
      artworkId,
      await makeJpeg(400, 300),
      "third.jpg",
    );
    const photos = third.artwork.photos;

    expect(photos.map((photo) => photo.order)).toEqual([0, 1, 2]);
    expect(photos.map((photo) => photo.id)).toEqual([
      first.entryId,
      second.entryId,
      third.entryId,
    ]);
    // The already-attached photos are untouched, and the new one is last.
    expect(photos[0].name).toBe("first.jpg");
    expect(photos[1].name).toBe("second.jpg");
    expect(photos[2].name).toBe("third.jpg");
    expect(photos[2].variants).toHaveLength(6);
    expect(
      photos[2].variants.every(
        (variant) => variant.contentType === "image/webp",
      ),
    ).toBe(true);
    expect(new Set(photos[2].variants.map((variant) => variant.key))).toEqual(
      new Set([
        "xxlarge",
        "xlarge",
        "square_lg",
        "square_sm",
        "large",
        "medium",
      ]),
    );

    // Every staged object was deleted after commit, and the seven final
    // objects are on the key algebra.
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
    expect(
      await listObjects(
        finalPhotoPrefix(owner.userId, ownedId, artworkId, third.entryId),
      ),
    ).toHaveLength(7);

    // The answer is the member read document, not a bespoke tool shape.
    const reread = await json<ArtworkRead>(
      await req("GET", `/api/v1/catalogues/${ownedId}/artworks/${artworkId}`, {
        cookies: owner.cookies,
      }),
    );
    expect(third.artwork).toEqual(reread);
  });

  it("appends an entry that was already processed, the shared core the URL road will call", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const entryId = uuid();
    const staged = await stagePhoto(
      owner.cookies,
      ownedId,
      artworkId,
      entryId,
      new File([await makeJpeg(200, 150)], "direct.jpg", {
        type: "image/jpeg",
      }),
    );
    expect(staged.status).toBe(200);
    await processMediaFor(owner.userId, ownedId, artworkId, entryId, "photo");

    const appended = await appendPhotoFor(
      owner.userId,
      ownedId,
      artworkId,
      entryId,
      "direct.jpg",
    );
    expect(appended.photos).toHaveLength(1);
    expect(appended.photos[0]).toMatchObject({
      id: entryId,
      name: "direct.jpg",
      order: 0,
    });
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
  });

  it("is a no-op when the same entry is completed again on the same work", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const attached = await attach(
      owner.userId,
      ownedId,
      artworkId,
      await makeJpeg(200, 150),
      "once.jpg",
    );

    const retried = await complete(
      owner.userId,
      ownedId,
      artworkId,
      attached.entryId,
      "once.jpg",
    );

    // The staged object is already gone; the retry must not look for it.
    expect(retried).toEqual(attached.artwork);
    expect(retried.photos).toHaveLength(1);
    expect(await photoCount(artworkId)).toBe(1);
  });

  it("refuses an entry id that is already attached to another work", async () => {
    const firstWork = await makeArtwork(owner.userId, ownedId);
    const otherWork = await makeArtwork(owner.userId, ownedId);
    const attached = await attach(
      owner.userId,
      ownedId,
      firstWork,
      await makeJpeg(200, 150),
      "moved.jpg",
    );

    const refusal = await complete(
      owner.userId,
      ownedId,
      otherWork,
      attached.entryId,
      "moved.jpg",
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("entryId");
    expect(await photoCount(otherWork)).toBe(0);
    expect(await photoCount(firstWork)).toBe(1);
  });

  it("refuses a Deleted work, and a missing work, as not-found", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const bytes = await makeJpeg(200, 150);
    const reserved = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );
    expect(await put(reserved, bytes)).toBe(200);

    await db
      .update(artworksTable)
      .set({ deletedAt: new Date() })
      .where(eq(artworksTable.id, artworkId));

    await expect(
      start(owner.userId, ownedId, artworkId, "image/jpeg", bytes.length),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
    // The staged entry exists; only the Deleted check keeps it out.
    await expect(
      complete(owner.userId, ownedId, artworkId, reserved.entryId),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
    expect(await photoCount(artworkId)).toBe(0);

    const missing = uuid();
    await expect(
      start(owner.userId, ownedId, missing, "image/jpeg", bytes.length),
    ).rejects.toMatchObject({ code: "not-found" });
    await expect(
      complete(owner.userId, ownedId, missing, uuid()),
    ).rejects.toMatchObject({ code: "not-found" });
  });

  it("attaches to a live Draft", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await db
      .update(artworksTable)
      .set({ status: "draft" })
      .where(eq(artworksTable.id, artworkId));

    const attached = await attach(
      owner.userId,
      ownedId,
      artworkId,
      await makeJpeg(200, 150),
      "draft.jpg",
    );

    expect(attached.artwork.status).toBe("draft");
    expect(attached.artwork.photos).toHaveLength(1);
  });

  it("refuses the eleventh completion before it processes the staged entry", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await insertPhotoRows(artworkId, MAX_ARTWORK_PHOTOS - 1);
    const bytes = await makeJpeg(200, 150);
    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );
    expect(await put(target, bytes)).toBe(200);
    // The reservation saw room; another write takes the last slot before
    // this completion runs.
    await insertPhotoRows(artworkId, 1, MAX_ARTWORK_PHOTOS - 1);

    const refusal = await complete(
      owner.userId,
      ownedId,
      artworkId,
      target.entryId,
      "eleventh.jpg",
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("photos");
    expect(await photoCount(artworkId)).toBe(MAX_ARTWORK_PHOTOS);
    // Only the original is staged: the cap is judged before process writes
    // any Variant.
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(1);
  });
});

describe("the stored object's verdict", () => {
  it("refuses a stored content type the guard never admitted", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const bytes = await makeJpeg(200, 150);
    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );
    // The local stand-in lets a suite forge the stored type; real S3 would
    // refuse the mismatch at the PUT.
    expect(await put(target, bytes, { "content-type": "image/gif" })).toBe(200);

    const refusal = await complete(
      owner.userId,
      ownedId,
      artworkId,
      target.entryId,
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(error.details).toMatchObject({
      fields: { file: "unsupported type" },
    });
    expect(await photoCount(artworkId)).toBe(0);
  });

  it("refuses a stored length past the cap", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      512,
    );
    expect(await put(target, new Uint8Array(MAX_IMAGE_BYTES + 1))).toBe(200);

    const refusal = await complete(
      owner.userId,
      ownedId,
      artworkId,
      target.entryId,
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(error.details).toMatchObject({ fields: { file: "too large" } });
    expect(await photoCount(artworkId)).toBe(0);
  });

  it("refuses an object that cannot be decoded", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const garbage = Uint8Array.from(new Uint8Array(64).fill(7));
    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      garbage.length,
    );
    expect(await put(target, garbage)).toBe(200);

    const refusal = await complete(
      owner.userId,
      ownedId,
      artworkId,
      target.entryId,
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ApiError);
    const error = refusal as ApiError;
    expect(error.code).toBe("validation");
    expect(error.details).toMatchObject({ fields: { file: "undecodable" } });
    expect(await photoCount(artworkId)).toBe(0);
  });
});

describe("a missing or discarded entry", () => {
  it("answers not-found when the entry was never staged", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await expect(
      complete(owner.userId, ownedId, artworkId, uuid()),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The staged entry does not exist or has been discarded",
    });
  });

  it("answers not-found when the entry was discarded after the upload", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const bytes = await makeJpeg(200, 150);
    const target = await start(
      owner.userId,
      ownedId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );
    expect(await put(target, bytes)).toBe(200);
    await discardMediaFor(owner.userId, ownedId, artworkId, target.entryId);

    await expect(
      complete(owner.userId, ownedId, artworkId, target.entryId),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(await photoCount(artworkId)).toBe(0);
  });
});

describe("the membership verdict", () => {
  it("lets the owner and a Collaborator reserve and complete, and refuses a non-member", async () => {
    const ownerWork = await makeArtwork(owner.userId, sharedId);
    const collaboratorWork = await makeArtwork(owner.userId, sharedId);

    const owned = await attach(
      owner.userId,
      sharedId,
      ownerWork,
      await makeJpeg(200, 150),
      "owner.jpg",
    );
    const shared = await attach(
      collaborator.userId,
      sharedId,
      collaboratorWork,
      await makeJpeg(200, 150),
      "collaborator.jpg",
    );
    expect(owned.artwork.photos).toHaveLength(1);
    expect(shared.artwork.photos).toHaveLength(1);

    await expect(
      start(stranger.userId, sharedId, ownerWork, "image/jpeg", 1024),
    ).rejects.toMatchObject({
      code: "forbidden",
      message: "You do not have access to this catalogue",
    });
    await expect(
      complete(stranger.userId, sharedId, collaboratorWork, uuid()),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(await photoCount(ownerWork)).toBe(1);
    expect(await photoCount(collaboratorWork)).toBe(1);
  });
});

describe("the write allowance", () => {
  it("keeps the reservation unmetered while completion spends one write", async () => {
    const busy = await freshUser("PhotoBusy");
    const catalogueId = await makeCatalogue(busy.userId, { name: "Busy" });
    const artworkId = await makeArtwork(busy.userId, catalogueId);
    for (let i = 0; i < AGENT_WRITE_CAPACITY; i += 1) {
      await call(busy.userId, "update_catalogue", {
        catalogueId,
        name: `Write ${i}`,
      });
    }

    const bytes = await makeJpeg(200, 150);
    const target = await start(
      busy.userId,
      catalogueId,
      artworkId,
      "image/jpeg",
      bytes.length,
    );
    expect(await put(target, bytes)).toBe(200);

    await expect(
      complete(busy.userId, catalogueId, artworkId, target.entryId),
    ).rejects.toMatchObject({ code: "rate-limited", status: 429 });
    expect(await photoCount(artworkId)).toBe(0);
  });
});

describe("the tool surface", () => {
  it("lists both tools with the write flags and prompt text the agent needs", () => {
    const startTool = tools.find((tool) => tool.name === "start_photo_upload");
    const completeTool = tools.find(
      (tool) => tool.name === "complete_photo_upload",
    );
    expect(startTool).toBeDefined();
    expect(completeTool).toBeDefined();
    expect(startTool?.write).not.toBe(true);
    expect(completeTool?.write).toBe(true);

    expect(startTool?.description).toMatch(/existing (work|Artwork)/i);
    expect(startTool?.description).toMatch(/PUT/);
    expect(startTool?.description).toMatch(/headers/i);
    expect(startTool?.description).toMatch(/complete_photo_upload/);
    expect(completeTool?.description).toMatch(/last/i);
    expect(completeTool?.description).toMatch(/retry/i);

    const create = tools.find((tool) => tool.name === "create_artwork");
    expect(create?.description).toMatch(/start_photo_upload/);
    expect(create?.description).not.toMatch(
      /Photos and documents are uploaded in the app, not here/,
    );
  });
});
