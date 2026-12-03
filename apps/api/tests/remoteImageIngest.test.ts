// The URL road's ingest core, with no socket in sight.
//
// This is the highest seam the URL success path can reach: the real guard
// rightly refuses the test server's loopback, so the fetch's own behaviour is
// proven in `remoteImageFetch.test.ts` and the bytes it would hand over are
// handed in here. Everything after that is production: membership, the Deleted
// check, the declaration guard, the ten-photo cap, the staged original, the
// 50 MP decode ceiling, the Variants, promotion and the append.
//
// The suite runs against the real Postgres and S3 stand-in, like every other
// API suite: a test that mocks them tests the mock.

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
} from "@arcula/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { processMediaFor } from "../src/artworkMedia";
import { closeDb, db } from "../src/db";
import { ApiError } from "../src/errors";
import {
  finalPhotoKey,
  finalPhotoPrefix,
  stagedArtworkPrefix,
} from "../src/media/keys";
import { appendPhotoFor } from "../src/photoAppend";
import { ingestRemoteImageFor } from "../src/remoteImage";
import { listObjects, readObject } from "../src/storage";
import { freshUser, uuid } from "./helpers/api";
import {
  makeArtwork,
  makeCatalogue,
  makeJpeg,
  stagePhoto,
} from "./helpers/fixtures";

const fieldsOf = (error: ApiError): Record<string, string> =>
  (error.details as { fields?: Record<string, string> } | undefined)?.fields ??
  {};

const refusal = async (run: Promise<unknown>): Promise<ApiError> => {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("The ingest admitted what the test expected it to refuse");
};

const photoCount = async (artworkId: string): Promise<number> =>
  (
    await db
      .select({ id: artworkPhotosTable.id })
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.artworkId, artworkId))
  ).length;

/** A photo placed by the reservation road, so the append has a real first. */
const attachExisting = async (
  user: { userId: string; cookies: string },
  catalogueId: string,
  artworkId: string,
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
): Promise<ArtworkRead> => {
  const entryId = uuid();
  const staged = await stagePhoto(
    user.cookies,
    catalogueId,
    artworkId,
    entryId,
    new File([bytes], name, { type: "image/jpeg" }),
  );
  expect(staged.status).toBe(200);
  await processMediaFor(user.userId, catalogueId, artworkId, entryId, "photo");
  return appendPhotoFor(user.userId, catalogueId, artworkId, entryId, name);
};

async function insertPhotoRows(
  artworkId: string,
  count: number,
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await db
      .insert(artworkPhotosTable)
      .values({ id: uuid(), artworkId, order: index, name: `${index}.jpg` });
  }
}

const makePng = async (): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp({
      create: {
        width: 60,
        height: 40,
        channels: 3,
        background: { r: 12, g: 90, b: 40 },
      },
    })
      .png()
      .toBuffer(),
  );

const makeTooManyPixels = async (): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp({
      create: {
        width: 7_100,
        height: 7_200,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    })
      .jpeg()
      .toBuffer(),
  );

let owner: { email: string; cookies: string; userId: string };
let collaborator: { email: string; cookies: string; userId: string };
let stranger: { email: string; cookies: string; userId: string };
let ownedId = "";
let sharedId = "";

beforeAll(async () => {
  owner = await freshUser("UrlOwner");
  collaborator = await freshUser("UrlCollaborator");
  stranger = await freshUser("UrlStranger");
  ownedId = await makeCatalogue(owner.userId, { name: "URL Owned" });
  sharedId = await makeCatalogue(owner.userId, { name: "URL Shared" });
  await db
    .insert(collaboratorsTable)
    .values({ catalogueId: sharedId, userId: collaborator.userId });
});

afterAll(async () => {
  await closeDb();
});

describe("ingestRemoteImageFor", () => {
  it("runs the same pipeline and append: last, Variants recorded, existing order untouched, original bytes kept", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const first = await attachExisting(
      owner,
      ownedId,
      artworkId,
      await makeJpeg(120, 90),
      "first.jpg",
    );
    const remoteBytes = await makeJpeg(400, 300);

    const read = await ingestRemoteImageFor(
      owner.userId,
      ownedId,
      artworkId,
      remoteBytes,
      "image/jpeg",
      "remote.jpg",
    );

    expect(read.photos.map((photo) => photo.order)).toEqual([0, 1]);
    expect(read.photos[0].id).toBe(first.photos[0].id);
    expect(read.photos[0].name).toBe("first.jpg");

    const appended = read.photos[1];
    expect(appended.name).toBe("remote.jpg");
    expect(appended.variants).toHaveLength(6);
    expect(
      appended.variants.every(
        (variant) => variant.contentType === "image/webp",
      ),
    ).toBe(true);

    // The original is the fetched bytes and type, not a re-encode.
    const original = await readObject(
      finalPhotoKey(
        owner.userId,
        ownedId,
        artworkId,
        appended.id,
        "original",
        "jpg",
      ),
    );
    expect(Buffer.from(original.bytes)).toEqual(Buffer.from(remoteBytes));
    expect(original.contentType).toBe("image/jpeg");

    // Promotion moved all seven objects; nothing is left in staging.
    expect(
      await listObjects(
        finalPhotoPrefix(owner.userId, ownedId, artworkId, appended.id),
      ),
    ).toHaveLength(7);
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
  });

  it('defaults the display name to "untitled" and keeps a PNG original', async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const png = await makePng();

    const read = await ingestRemoteImageFor(
      owner.userId,
      ownedId,
      artworkId,
      png,
      "image/png",
    );

    expect(read.photos).toHaveLength(1);
    expect(read.photos[0].name).toBe("untitled");
    const original = await readObject(
      finalPhotoKey(
        owner.userId,
        ownedId,
        artworkId,
        read.photos[0].id,
        "original",
        "png",
      ),
    );
    expect(original.contentType).toBe("image/png");
    expect(Buffer.from(original.bytes)).toEqual(Buffer.from(png));
  });

  it("lets the owner and a Collaborator attach, and refuses a non-member", async () => {
    const ownerWork = await makeArtwork(owner.userId, sharedId);
    const collaboratorWork = await makeArtwork(owner.userId, sharedId);

    const owned = await ingestRemoteImageFor(
      owner.userId,
      sharedId,
      ownerWork,
      await makeJpeg(80, 60),
      "image/jpeg",
      "owner.jpg",
    );
    const shared = await ingestRemoteImageFor(
      collaborator.userId,
      sharedId,
      collaboratorWork,
      await makeJpeg(80, 60),
      "image/jpeg",
      "collaborator.jpg",
    );
    expect(owned.photos).toHaveLength(1);
    expect(shared.photos).toHaveLength(1);

    const error = await refusal(
      ingestRemoteImageFor(
        stranger.userId,
        sharedId,
        ownerWork,
        await makeJpeg(80, 60),
        "image/jpeg",
      ),
    );
    expect(error.code).toBe("forbidden");
    expect(await photoCount(ownerWork)).toBe(1);
  });

  it("refuses a Deleted work and attaches to a live Draft", async () => {
    const deletedWork = await makeArtwork(owner.userId, ownedId);
    await db
      .update(artworksTable)
      .set({ deletedAt: new Date() })
      .where(eq(artworksTable.id, deletedWork));

    await expect(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        deletedWork,
        await makeJpeg(80, 60),
        "image/jpeg",
      ),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
    expect(await photoCount(deletedWork)).toBe(0);

    const draftWork = await makeArtwork(owner.userId, ownedId);
    await db
      .update(artworksTable)
      .set({ status: "draft" })
      .where(eq(artworksTable.id, draftWork));
    const read = await ingestRemoteImageFor(
      owner.userId,
      ownedId,
      draftWork,
      await makeJpeg(80, 60),
      "image/jpeg",
      "draft.jpg",
    );
    expect(read.status).toBe("draft");
    expect(read.photos).toHaveLength(1);
  });

  it("refuses the eleventh photo before staging anything", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await insertPhotoRows(artworkId, MAX_ARTWORK_PHOTOS);

    const error = await refusal(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        artworkId,
        await makeJpeg(80, 60),
        "image/jpeg",
      ),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("photos");
    expect(await photoCount(artworkId)).toBe(MAX_ARTWORK_PHOTOS);
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
  });

  it("refuses an image above the 50 MP ceiling", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const error = await refusal(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        artworkId,
        await makeTooManyPixels(),
        "image/jpeg",
      ),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toEqual({ file: "too many pixels" });
    expect(await photoCount(artworkId)).toBe(0);
  });

  it("refuses bytes that cannot be decoded, leaving only a staged object", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const garbage = Uint8Array.from(new Uint8Array(64).fill(7));

    const error = await refusal(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        artworkId,
        garbage,
        "image/jpeg",
      ),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toEqual({ file: "undecodable" });
    expect(await photoCount(artworkId)).toBe(0);
    // The failed original is what the staging lifecycle sweeps; no final
    // object and no row were written.
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(1);
  });

  it("refuses an over-cap body and an unaccepted type before staging", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const tooBig = new Uint8Array(MAX_IMAGE_BYTES + 1);
    const sizeError = await refusal(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        artworkId,
        tooBig,
        "image/jpeg",
      ),
    );
    expect(sizeError.code).toBe("validation");
    expect(fieldsOf(sizeError)).toEqual({ file: "too large" });

    const typeError = await refusal(
      ingestRemoteImageFor(
        owner.userId,
        ownedId,
        artworkId,
        await makeJpeg(80, 60),
        "image/gif",
      ),
    );
    expect(typeError.code).toBe("validation");
    expect(fieldsOf(typeError)).toEqual({ file: "unsupported type" });

    expect(await photoCount(artworkId)).toBe(0);
    expect(
      await listObjects(stagedArtworkPrefix(owner.userId, ownedId, artworkId)),
    ).toHaveLength(0);
  });
});
