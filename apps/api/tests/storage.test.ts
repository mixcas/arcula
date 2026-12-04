// The S3 primitives against the real stand-in: the local stack is
// the test environment — no MSW, no stubbed object layer.
//
// The keys are random per run, so the suite never collides with what a
// dev server has stored, and its afterAll removes only what it created;
// `db:reset` remains the full clean.

import { afterAll, describe, expect, it } from "vitest";
import {
  copyObject,
  copyObjectPreservingMetadata,
  deleteObject,
  headObject,
  isObjectMissing,
  listObjects,
  objectBytes,
  PRESIGNED_PUT_TTL_SECONDS,
  presignPut,
  putObject,
  readObject,
} from "../src/storage";
import {
  finalPhotoKey,
  stagingOriginalKey,
  stagingVariantKey,
} from "../src/media/keys";
import { encodeStagedName } from "../src/media/stagedName";

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
const USER = `u-${stamp}`;
const CID = `c-${stamp}`;
const AID = `a-${stamp}`;

const created: string[] = [];
function track(key: string): string {
  created.push(key);
  return key;
}

afterAll(async () => {
  for (const key of created) {
    try {
      await deleteObject(key);
    } catch {
      // A sweep failure is not this suite's concern; db:reset cleans up.
    }
  }
});

const BANNER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("put / get / head", () => {
  it("puts and gets the same bytes back, with the recorded content type", async () => {
    const key = track(stagingOriginalKey(USER, CID, AID, "e1", "png"));
    await putObject(key, BANNER, "image/png");

    const head = await headObject(key);
    expect(head.ContentType).toBe("image/png");
    expect(head.ContentLength).toBe(BANNER.byteLength);

    const bytes = await objectBytes(key);
    expect(Array.from(bytes)).toEqual(Array.from(BANNER));
  });

  it("reports a missing object as missing, on get and head", async () => {
    const missing = stagingOriginalKey(USER, CID, AID, "absent", "png");
    await expect(objectBytes(missing)).rejects.toThrow();
    await expect(headObject(missing)).rejects.toThrow();

    for (const op of [
      () => objectBytes(missing).catch((e: unknown) => e),
      () => headObject(missing).catch((e: unknown) => e),
    ]) {
      expect(isObjectMissing(await op())).toBe(true);
    }
  });
});

describe("copy", () => {
  it("copies within the bucket and serves the destination's content type", async () => {
    const from = track(
      stagingVariantKey(USER, CID, AID, "e2", "square_lg", "webp"),
    );
    const to = track(finalPhotoKey(USER, CID, AID, "e2", "square_lg", "webp"));
    await putObject(from, BANNER, "image/webp");

    await copyObject(from, to, "image/webp");

    const head = await headObject(to);
    expect(head.ContentType).toBe("image/webp");
    expect(Array.from(await objectBytes(to))).toEqual(Array.from(BANNER));
  });

  // The rename helper reads the source so it can forward the recorded type and
  // metadata explicitly; this proves the destination's record is the source's,
  // not a caller-held guess. The read is about forwarding, not a COPY defect.
  it("copies while preserving the content type and custom metadata", async () => {
    const from = track(stagingOriginalKey(USER, CID, AID, "preserved", "png"));
    const to = track(
      finalPhotoKey(USER, CID, AID, "preserved", "original", "png"),
    );
    const name = encodeStagedName("sketch 01.png");
    const upload = await presignPut(from, "image/png", { name });
    const res = await fetch(upload.url, {
      method: "PUT",
      headers: upload.headers,
      body: BANNER,
    });
    expect(res.status).toBe(200);

    const source = await headObject(from);
    await copyObjectPreservingMetadata(from, to);

    const destination = await headObject(to);
    expect(destination.ContentType).toBe(source.ContentType);
    expect(destination.Metadata?.name).toBe(name);
    expect(Array.from(await objectBytes(to))).toEqual(Array.from(BANNER));
  });
});

describe("presigned PUT", () => {
  // The stand-in runs without an S3 identity, so it accepts anonymous
  // requests and never verifies the signature (a wrong or absent
  // `content-type`, and even a tampered `X-Amz-Signature`, all answer 200
  // locally). What it can prove is the half the browser depends on: the URL
  // our client mints, with the headers it tells the client to send, stores
  // the bytes under the staged key with the declared type. The pinning is
  // asserted on the URL itself, which is what real S3 verifies.
  it("round-trips a PUT with exactly the returned headers", async () => {
    const key = track(stagingOriginalKey(USER, CID, AID, "presigned", "png"));
    const upload = await presignPut(key, "image/png");

    const res = await fetch(upload.url, {
      method: "PUT",
      headers: upload.headers,
      body: BANNER,
    });
    expect(res.status).toBe(200);

    const read = await readObject(key);
    expect(Array.from(read.bytes)).toEqual(Array.from(BANNER));
    expect(read.contentType).toBe("image/png");
  });

  it("signs the content type and expires on the module's lifetime", async () => {
    const key = stagingOriginalKey(USER, CID, AID, "signed", "png");
    const upload = await presignPut(key, "image/png");
    const params = new URL(upload.url).searchParams;

    expect(params.get("X-Amz-SignedHeaders")?.split(";")).toContain(
      "content-type",
    );
    expect(upload.headers["content-type"]).toBe("image/png");
    expect(params.get("X-Amz-Expires")).toBe(String(PRESIGNED_PUT_TTL_SECONDS));
  });

  // The original's filename has to survive the direct hop: the process call
  // carries only the entry id, so the name is recorded on the object itself
  // and read back when the bytes are validated. It rides as a SIGNED header,
  // not a query parameter — a name in the URL is a name in every access log
  // and in the session replay, and signing it means a client cannot rewrite
  // it between the presign and the PUT.
  it("round-trips a staged name through a signed metadata header", async () => {
    const key = track(stagingOriginalKey(USER, CID, AID, "named", "jpg"));
    const name = encodeStagedName("résumé scan.jpg");
    const upload = await presignPut(key, "image/jpeg", { name });

    const params = new URL(upload.url).searchParams;
    expect(params.get("X-Amz-SignedHeaders")?.split(";")).toContain(
      "x-amz-meta-name",
    );
    expect(params.has("x-amz-meta-name")).toBe(false);
    expect(upload.headers["x-amz-meta-name"]).toBe(name);

    const res = await fetch(upload.url, {
      method: "PUT",
      headers: upload.headers,
      body: BANNER,
    });
    expect(res.status).toBe(200);

    // What process reads back: the stored type and the recorded name, off the
    // same object the client wrote.
    const head = await headObject(key);
    expect(head.ContentType).toBe("image/jpeg");
    expect(head.Metadata?.name).toBe(name);
    const read = await readObject(key);
    expect(read.contentType).toBe("image/jpeg");
    expect(read.metadata?.name).toBe(name);
  });
});

describe("list / delete", () => {
  it("lists exactly the objects under a prefix, and delete removes", async () => {
    // A dedicated artwork: the copy test above already writes a final
    // object under this suite's `{USER}/{CID}/{AID}/photos/` prefix, and
    // the listing must be exact.
    const listAid = `${AID}-list`;
    const prefix = `artworks/${USER}/${CID}/${listAid}/photos/`;
    const inPrefix = [
      track(finalPhotoKey(USER, CID, listAid, "e3", "original", "jpg")),
      track(finalPhotoKey(USER, CID, listAid, "e3", "medium", "webp")),
      track(finalPhotoKey(USER, CID, listAid, "e4", "medium", "webp")),
    ];
    const elsewhere = track(
      finalPhotoKey(USER, CID, "other-art", "e3", "medium", "webp"),
    );
    for (const key of [...inPrefix, elsewhere]) {
      await putObject(key, BANNER, "image/webp");
    }

    expect(await listObjects(prefix)).toEqual(expect.arrayContaining(inPrefix));
    expect((await listObjects(prefix)).length).toBe(inPrefix.length);

    await deleteObject(inPrefix[0]);
    expect(await listObjects(prefix)).toEqual(
      expect.arrayContaining(inPrefix.slice(1)),
    );
    // Deleting a missing key is a no-op, not an error.
    await expect(deleteObject(inPrefix[0])).resolves.toBeDefined();
  });
});
