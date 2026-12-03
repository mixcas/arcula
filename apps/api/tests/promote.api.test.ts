// Promotion at its seam: `promoteEntry` driven directly against the real
// stack (real S3 objects, real Sharp), because the PDF-import batch path calls
// it outside a save route. The save route's own behaviour stays in
// save.api.test.ts; this suite is about the two things #394 adds — a source
// staging id distinct from the destination artwork id, and Sharp regeneration
// from the staged original instead of copying a browser-staged preview.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { closeDb } from "../src/db";
import {
  finalPhotoKey,
  finalPhotoPrefix,
  parseMediaKey,
  stagedArtworkPrefix,
  stagedOriginalPrefix,
  stagedVariantPrefix,
  stagingOriginalKey,
  stagingVariantKey,
} from "../src/media/keys";
import { promoteEntry } from "../src/media/promote";
import {
  deleteObject,
  listObjects,
  putObject,
  readObject,
} from "../src/storage";
import { freshUser, uuid } from "./helpers/api";
import {
  makeCatalogue,
  makeJpeg,
  processEntry,
  stagePhoto,
} from "./helpers/fixtures";

const RUN = Math.random().toString(36).slice(2, 10);
// Hyphen- and underscore-free, like every minted id the routes accept.
const minted = (label: string): string => `${label}${RUN}`;

const VARIANTS = [
  "xxlarge",
  "xlarge",
  "square_lg",
  "square_sm",
  "large",
  "medium",
];

let owner: Awaited<ReturnType<typeof freshUser>>;
let cid: string;

beforeAll(async () => {
  owner = await freshUser("Promote");
  cid = await makeCatalogue(owner.userId);
});

afterAll(async () => {
  await closeDb();
});

/** Stage one photo under `artworkSegment` and let the real process route
 *  generate its six staged variants, exactly as the save form does. */
async function stageAndProcess(
  artworkSegment: string,
  entryId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const staged = await stagePhoto(
    owner.cookies,
    cid,
    artworkSegment,
    entryId,
    new File([bytes], "scan.jpg", { type: "image/jpeg" }),
  );
  expect(staged.status).toBe(200);
  const processed = await processEntry(
    owner.cookies,
    cid,
    artworkSegment,
    "photos",
    JSON.stringify({ entryId }),
  );
  expect(processed.status).toBe(200);
}

describe("promoteEntry", () => {
  it("promotes from the artwork id when no source staging id is given", async () => {
    const aid = uuid();
    const entryId = minted("plain");
    await stageAndProcess(aid, entryId, await makeJpeg(400, 300));

    const promoted = await promoteEntry({
      population: "photo",
      namespaceId: owner.userId,
      uploaderId: owner.userId,
      catalogueId: cid,
      artworkId: aid,
      entryId,
    });

    expect(promoted.original.key).toBe("original");
    // The copy path returns the staged listing's order; the set is what
    // matters (the serializer owns display order).
    expect(promoted.variants.map((v) => v.key).sort()).toEqual(
      [...VARIANTS].sort(),
    );
    const finals = await listObjects(
      finalPhotoPrefix(owner.userId, cid, aid, entryId),
    );
    expect(finals).toHaveLength(7);
    for (const key of finals) {
      const parsed = parseMediaKey(key);
      expect(parsed?.kind).toBe("final");
      expect(parsed?.artworkId).toBe(aid);
      expect(parsed?.entryId).toBe(entryId);
    }
    expect(promoted.stagedKeys).toHaveLength(7);
    for (const key of promoted.stagedKeys) {
      expect(key.startsWith(stagedArtworkPrefix(owner.userId, cid, aid))).toBe(
        true,
      );
    }
  });

  it("promotes a job-staged photo onto a different artwork's final keys", async () => {
    const jobId = minted("job");
    const artworkId = uuid();
    const entryId = minted("moved");
    await stageAndProcess(jobId, entryId, await makeJpeg(400, 300));

    const before = [
      ...(await listObjects(
        stagedOriginalPrefix(owner.userId, cid, jobId, entryId),
      )),
      ...(await listObjects(
        stagedVariantPrefix(owner.userId, cid, jobId, entryId),
      )),
    ];
    expect(before).toHaveLength(7);

    const promoted = await promoteEntry({
      population: "photo",
      namespaceId: owner.userId,
      uploaderId: owner.userId,
      catalogueId: cid,
      artworkId,
      stagedArtworkId: jobId,
      entryId,
      regenerateVariants: true,
    });

    // Every final object is under the destination artwork, including all six
    // regenerated WebP variants in spec order.
    expect(promoted.original.key).toBe("original");
    expect(promoted.original.contentType).toBe("image/jpeg");
    expect(promoted.variants.map((v) => v.key)).toEqual(VARIANTS);
    expect(promoted.variants.map((v) => v.contentType)).toEqual(
      VARIANTS.map(() => "image/webp"),
    );
    const finals = await listObjects(
      finalPhotoPrefix(owner.userId, cid, artworkId, entryId),
    );
    expect(finals).toHaveLength(7);
    for (const key of finals) {
      const parsed = parseMediaKey(key);
      expect(parsed?.kind).toBe("final");
      expect(parsed?.artworkId).toBe(artworkId);
      expect(parsed?.entryId).toBe(entryId);
    }

    // Cleanup keys name the source job prefix only — never the destination.
    expect(promoted.stagedKeys).toHaveLength(7);
    expect(new Set(promoted.stagedKeys)).toEqual(new Set(before));
    for (const key of promoted.stagedKeys) {
      expect(
        key.startsWith(stagedArtworkPrefix(owner.userId, cid, jobId)),
      ).toBe(true);
      expect(
        key.startsWith(finalPhotoPrefix(owner.userId, cid, artworkId, entryId)),
      ).toBe(false);
    }

    for (const key of promoted.stagedKeys) {
      await deleteObject(key);
    }
    expect(
      await listObjects(
        stagedOriginalPrefix(owner.userId, cid, jobId, entryId),
      ),
    ).toEqual([]);
    expect(
      await listObjects(stagedVariantPrefix(owner.userId, cid, jobId, entryId)),
    ).toEqual([]);
  });

  it("regenerates the square_sm from the original, not the staged preview", async () => {
    const jobId = minted("poisonjob");
    const artworkId = uuid();
    const entryId = minted("poison");
    // Blue original; the browser's review thumbnail is deliberately red.
    await stageAndProcess(
      jobId,
      entryId,
      await makeJpeg(400, 300, { r: 40, g: 90, b: 200 }),
    );
    const previewKey = stagingVariantKey(
      owner.userId,
      cid,
      jobId,
      entryId,
      "square_sm",
      "webp",
    );
    const poison = await sharp({
      create: {
        width: 400,
        height: 400,
        channels: 3,
        background: { r: 250, g: 20, b: 20 },
      },
    })
      .webp()
      .toBuffer();
    await putObject(previewKey, new Uint8Array(poison), "image/webp");

    const promoted = await promoteEntry({
      population: "photo",
      namespaceId: owner.userId,
      uploaderId: owner.userId,
      catalogueId: cid,
      artworkId,
      stagedArtworkId: jobId,
      entryId,
      regenerateVariants: true,
    });

    // The preview is still the entry's staged object to clean up...
    expect(promoted.stagedKeys).toContain(previewKey);
    // ...but the final square_sm comes from the original's blue pixels.
    const finalKey = finalPhotoKey(
      owner.userId,
      cid,
      artworkId,
      entryId,
      "square_sm",
      "webp",
    );
    const { bytes } = await readObject(finalKey);
    const { data, info } = await sharp(bytes)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect({ width: info.width, height: info.height }).toEqual({
      width: 400,
      height: 400,
    });
    const centre =
      (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) *
      info.channels;
    const [r, , b] = [data[centre], data[centre + 1], data[centre + 2]];
    expect(b).toBeGreaterThan(r);
  });

  it("leaves a sibling entry under the same source prefix untouched", async () => {
    const jobId = minted("sibjob");
    const artworkId = uuid();
    const entryId = minted("sib");
    const siblingId = `${entryId}_d`;
    await stageAndProcess(jobId, entryId, await makeJpeg(400, 300));

    // `abc_d` collides with `abc`'s variant prefix (`abc_`); the parser is
    // what tells them apart. Written directly because a minted entry id
    // cannot contain an underscore.
    const siblingOriginal = stagingOriginalKey(
      owner.userId,
      cid,
      jobId,
      siblingId,
      "jpg",
    );
    const siblingVariant = stagingVariantKey(
      owner.userId,
      cid,
      jobId,
      siblingId,
      "square_sm",
      "webp",
    );
    await putObject(
      siblingOriginal,
      await makeJpeg(120, 90, { r: 10, g: 200, b: 10 }),
      "image/jpeg",
    );
    await putObject(
      siblingVariant,
      new Uint8Array(
        await sharp({
          create: {
            width: 400,
            height: 400,
            channels: 3,
            background: { r: 10, g: 200, b: 10 },
          },
        })
          .webp()
          .toBuffer(),
      ),
      "image/webp",
    );

    const promoted = await promoteEntry({
      population: "photo",
      namespaceId: owner.userId,
      uploaderId: owner.userId,
      catalogueId: cid,
      artworkId,
      stagedArtworkId: jobId,
      entryId,
    });

    expect(promoted.stagedKeys.some((key) => key.includes(siblingId))).toBe(
      false,
    );
    expect(
      await listObjects(
        finalPhotoPrefix(owner.userId, cid, artworkId, siblingId),
      ),
    ).toEqual([]);
    expect(
      await listObjects(
        stagedOriginalPrefix(owner.userId, cid, jobId, siblingId),
      ),
    ).toEqual([siblingOriginal]);
    expect(
      await listObjects(
        stagedVariantPrefix(owner.userId, cid, jobId, siblingId),
      ),
    ).toEqual([siblingVariant]);
  });
});
