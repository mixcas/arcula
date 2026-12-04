// `get_artwork_photo` at the dispatcher and transport seams: a verified user
// id and an argument bag in, one image out — or the artwork read's one uniform
// `not-found`.
//
// The access verdict itself is `access.test.ts`'s and the serialization is
// `serialize.test.ts`'s. What is asserted here is the tool's own decisions:
// which photo is the default, which Variant the ladder picks, that the bytes
// are the chosen Variant's and never the original, that the caption names what
// the agent sees, and that the transport turns the neutral result into an MCP
// image block rather than text.
//
// The rows and the objects are seeded together, because the tool reads the
// Variant list from the database and the bytes from storage: a fixture that
// only wrote one of the two would not prove the tool joins them.

import {
  artworks as artworksTable,
  artworkPhotos as artworkPhotosTable,
  artworkPhotoVariants as artworkPhotoVariantsTable,
  catalogueCollaborators as collaboratorsTable,
} from "@arcula/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readArtworkPhotoFor } from "../src/artworkPhotoRead";
import { closeDb, db } from "../src/db";
import { dispatchTool } from "../src/mcp/dispatcher";
import { mcpHandler } from "../src/mcp/server";
import { extensionFor, finalPhotoKey } from "../src/media/keys";
import { putObject } from "../src/storage";
import { freshUser, uuid } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

/** The neutral image result the tool returns and the transport translates. */
interface ImageAnswer {
  kind: "image";
  data: string;
  mimeType: string;
  caption: string;
}

const getPhoto = async (
  userId: string,
  args: { catalogueId: string; artworkId: string; entryId?: string },
): Promise<ImageAnswer> =>
  (await dispatchTool({
    userId,
    name: "get_artwork_photo",
    args,
  })) as ImageAnswer;

const bytesOf = (data: string): Uint8Array =>
  new Uint8Array(Buffer.from(data, "base64"));

const textOf = (data: string): string =>
  new TextDecoder().decode(bytesOf(data));

interface VariantSeed {
  key: "original" | "large" | "medium" | "square_lg";
  width: number;
  height: number;
  contentType: string;
  /** Distinct bytes make the chosen Variant identifiable. */
  body: string;
  /** A row with no object proves the ladder steps past a genuinely missing one. */
  skipObject?: boolean;
}

interface PhotoSeed {
  order: number;
  name: string;
  variants: VariantSeed[];
}

const webp = (key: string, width: number, height: number, body: string) => ({
  key: key as VariantSeed["key"],
  width,
  height,
  contentType: "image/webp",
  body,
});

async function insertWork(
  catalogueId: string,
  userId: string,
  values: {
    title: string;
    artistName: string;
    status?: "draft" | "published";
    deleted?: boolean;
  },
): Promise<string> {
  const id = uuid();
  await db.insert(artworksTable).values({
    id,
    userId,
    catalogueId,
    title: values.title,
    artistName: values.artistName,
    status: values.status ?? "published",
    deletedAt: values.deleted ? new Date("2026-02-01T00:00:00.000Z") : null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  return id;
}

async function addPhoto(
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  seed: PhotoSeed,
): Promise<string> {
  const id = uuid();
  await db.insert(artworkPhotosTable).values({
    id,
    artworkId,
    order: seed.order,
    name: seed.name,
  });
  for (const variant of seed.variants) {
    const bytes = new TextEncoder().encode(variant.body);
    await db.insert(artworkPhotoVariantsTable).values({
      parentKind: "photo",
      parentId: id,
      key: variant.key,
      width: variant.width,
      height: variant.height,
      size: bytes.byteLength,
      contentType: variant.contentType,
    });
    if (variant.skipObject) continue;
    const ext = extensionFor(variant.contentType);
    if (ext === null)
      throw new Error(`Unrecognised fixture type ${variant.contentType}`);
    await putObject(
      finalPhotoKey(namespaceId, catalogueId, artworkId, id, variant.key, ext),
      bytes,
      variant.contentType,
    );
  }
  return id;
}

let owner: { cookies: string; userId: string };
let collaborator: { cookies: string; userId: string };
let stranger: { cookies: string; userId: string };

let catalogueId = "";
let privateCatalogueId = "";

let publicWorkId = "";
let fallbackWorkId = "";
let squareOnlyWorkId = "";
let missingLargeWorkId = "";
let draftWorkId = "";
let deletedWorkId = "";
let privateWorkId = "";

let firstPhotoId = "";
let secondPhotoId = "";
let draftPhotoId = "";

beforeAll(async () => {
  owner = await freshUser("PhotoOwner");
  collaborator = await freshUser("PhotoCollaborator");
  stranger = await freshUser("PhotoStranger");

  catalogueId = await makeCatalogue(owner.userId, {
    name: "Photo Inventory",
    isPublic: true,
    kind: "inventory",
  });
  privateCatalogueId = await makeCatalogue(owner.userId, {
    name: "Photo Private",
    isPublic: false,
  });
  await db.insert(collaboratorsTable).values({
    catalogueId,
    userId: collaborator.userId,
  });

  // Three photos: the first by order is the default, and the second is the
  // one an explicit entry id names.
  publicWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Blue Nude",
    artistName: "Henri Matisse",
  });
  firstPhotoId = await addPhoto(owner.userId, catalogueId, publicWorkId, {
    order: 0,
    name: "blue-nude.jpg",
    variants: [
      {
        key: "original",
        width: 2400,
        height: 1800,
        contentType: "image/jpeg",
        body: "original-first",
      },
      webp("large", 1200, 900, "large-first"),
      webp("medium", 800, 600, "medium-first"),
      webp("square_lg", 800, 800, "square-first"),
    ],
  });
  secondPhotoId = await addPhoto(owner.userId, catalogueId, publicWorkId, {
    order: 1,
    name: "blue-nude-detail.jpg",
    variants: [
      {
        key: "original",
        width: 900,
        height: 1200,
        contentType: "image/jpeg",
        body: "original-second",
      },
      webp("large", 675, 900, "large-second"),
      webp("medium", 450, 600, "medium-second"),
      webp("square_lg", 800, 800, "square-second"),
    ],
  });
  // The third photo has only a square, so the work's default is still the
  // first and its count is still three.
  await addPhoto(owner.userId, catalogueId, publicWorkId, {
    order: 2,
    name: "blue-nude-detail-2.jpg",
    variants: [
      {
        key: "original",
        width: 1200,
        height: 900,
        contentType: "image/jpeg",
        body: "original-third",
      },
      webp("square_lg", 800, 800, "square-third"),
    ],
  });

  // A photo with no `large` row: the ladder must choose `medium`.
  fallbackWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Older Work",
    artistName: "Roxana Alvarado",
  });
  await addPhoto(owner.userId, catalogueId, fallbackWorkId, {
    order: 0,
    name: "older.jpg",
    variants: [
      {
        key: "original",
        width: 1600,
        height: 1200,
        contentType: "image/jpeg",
        body: "original-fallback",
      },
      webp("medium", 800, 600, "medium-fallback"),
      webp("square_lg", 800, 800, "square-fallback"),
    ],
  });

  // Neither `large` nor `medium`: the ladder ends on `square_lg`.
  squareOnlyWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Square Only",
    artistName: "Roxana Alvarado",
  });
  await addPhoto(owner.userId, catalogueId, squareOnlyWorkId, {
    order: 0,
    name: "square.jpg",
    variants: [
      {
        key: "original",
        width: 1600,
        height: 1200,
        contentType: "image/jpeg",
        body: "original-square",
      },
      webp("square_lg", 800, 800, "square-only"),
    ],
  });

  // A recorded `large` whose object is gone: a torn save or a deleted object
  // still falls back rather than failing the whole read.
  missingLargeWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Torn Save",
    artistName: "Roxana Alvarado",
  });
  await addPhoto(owner.userId, catalogueId, missingLargeWorkId, {
    order: 0,
    name: "torn.jpg",
    variants: [
      {
        key: "original",
        width: 1600,
        height: 1200,
        contentType: "image/jpeg",
        body: "original-torn",
      },
      { ...webp("large", 1200, 900, "large-torn"), skipObject: true },
      webp("medium", 800, 600, "medium-torn"),
    ],
  });

  draftWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Unfinished Work",
    artistName: "Henri Matisse",
    status: "draft",
  });
  draftPhotoId = await addPhoto(owner.userId, catalogueId, draftWorkId, {
    order: 0,
    name: "unfinished.jpg",
    variants: [
      {
        key: "original",
        width: 1200,
        height: 900,
        contentType: "image/jpeg",
        body: "original-draft",
      },
      webp("large", 1200, 900, "large-draft"),
    ],
  });

  deletedWorkId = await insertWork(catalogueId, owner.userId, {
    title: "Lost Work",
    artistName: "Henri Matisse",
    deleted: true,
  });
  await addPhoto(owner.userId, catalogueId, deletedWorkId, {
    order: 0,
    name: "lost.jpg",
    variants: [
      {
        key: "original",
        width: 1200,
        height: 900,
        contentType: "image/jpeg",
        body: "original-lost",
      },
      webp("large", 1200, 900, "large-lost"),
    ],
  });

  privateWorkId = await insertWork(privateCatalogueId, owner.userId, {
    title: "Private Work",
    artistName: "Roxana Alvarado",
  });
  await addPhoto(owner.userId, privateCatalogueId, privateWorkId, {
    order: 0,
    name: "private.jpg",
    variants: [
      {
        key: "original",
        width: 1200,
        height: 900,
        contentType: "image/jpeg",
        body: "original-private",
      },
      webp("large", 1200, 900, "large-private"),
    ],
  });
});

afterAll(async () => {
  await closeDb();
});

describe("get_artwork_photo", () => {
  it("answers the first photo's large Variant to a member, with a named caption", async () => {
    const answer = await getPhoto(owner.userId, {
      catalogueId,
      artworkId: publicWorkId,
    });
    expect(answer.kind).toBe("image");
    // The chosen Variant's bytes — not the original's, and not another photo's.
    expect(textOf(answer.data)).toBe("large-first");
    expect(answer.mimeType).toBe("image/webp");
    // Photo, work, dimensions and the work's photo count, in one caption.
    expect(answer.caption).toContain("Photo 1 of 3");
    expect(answer.caption).toContain("blue-nude.jpg");
    expect(answer.caption).toContain("Blue Nude");
    expect(answer.caption).toContain("Henri Matisse");
    expect(answer.caption).toContain("1200×900");
  });

  it("answers the photo an entry id names, keeping its own index", async () => {
    const answer = await getPhoto(owner.userId, {
      catalogueId,
      artworkId: publicWorkId,
      entryId: secondPhotoId,
    });
    expect(textOf(answer.data)).toBe("large-second");
    expect(answer.caption).toContain("Photo 2 of 3");
    expect(answer.caption).toContain("blue-nude-detail.jpg");
    expect(answer.caption).toContain("675×900");
  });

  it("answers a collaborator a Draft's photo", async () => {
    const answer = await getPhoto(collaborator.userId, {
      catalogueId,
      artworkId: draftWorkId,
    });
    expect(textOf(answer.data)).toBe("large-draft");
    expect(answer.caption).toContain("Unfinished Work");
  });

  it("answers a Visitor a published photo in a public Catalogue", async () => {
    const answer = await getPhoto(stranger.userId, {
      catalogueId,
      artworkId: publicWorkId,
    });
    expect(answer.kind).toBe("image");
    expect(textOf(answer.data)).toBe("large-first");
  });

  it("refuses a Draft to a non-member as the same not-found", async () => {
    await expect(
      getPhoto(stranger.userId, { catalogueId, artworkId: draftWorkId }),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
  });

  it("refuses a Deleted work to a member as not-found", async () => {
    await expect(
      getPhoto(owner.userId, { catalogueId, artworkId: deletedWorkId }),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
  });

  it("refuses a private Catalogue to a non-member, and answers its owner", async () => {
    await expect(
      getPhoto(stranger.userId, {
        catalogueId: privateCatalogueId,
        artworkId: privateWorkId,
      }),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
    const own = await getPhoto(owner.userId, {
      catalogueId: privateCatalogueId,
      artworkId: privateWorkId,
    });
    expect(textOf(own.data)).toBe("large-private");
  });

  it("falls back to medium when the large Variant is absent", async () => {
    const answer = await getPhoto(owner.userId, {
      catalogueId,
      artworkId: fallbackWorkId,
    });
    expect(textOf(answer.data)).toBe("medium-fallback");
    expect(answer.caption).toContain("800×600");
  });

  it("falls back to square_lg when neither large nor medium is present", async () => {
    const answer = await getPhoto(owner.userId, {
      catalogueId,
      artworkId: squareOnlyWorkId,
    });
    expect(textOf(answer.data)).toBe("square-only");
    expect(answer.caption).toContain("800×800");
  });

  it("steps past a recorded Variant whose object is missing", async () => {
    const answer = await getPhoto(owner.userId, {
      catalogueId,
      artworkId: missingLargeWorkId,
    });
    expect(textOf(answer.data)).toBe("medium-torn");
  });

  it("refuses an entry id that belongs to another work", async () => {
    await expect(
      getPhoto(owner.userId, {
        catalogueId,
        artworkId: publicWorkId,
        entryId: draftPhotoId,
      }),
    ).rejects.toMatchObject({ code: "not-found" });
  });

  it("refuses an entry id that does not exist", async () => {
    await expect(
      getPhoto(owner.userId, {
        catalogueId,
        artworkId: publicWorkId,
        entryId: "noSuchPhoto",
      }),
    ).rejects.toMatchObject({ code: "not-found" });
  });

  it("answers not-found for a missing work or one in another Catalogue", async () => {
    await expect(
      getPhoto(owner.userId, {
        catalogueId,
        artworkId: "no-such-artwork",
      }),
    ).rejects.toMatchObject({ code: "not-found" });
    await expect(
      getPhoto(owner.userId, {
        catalogueId: privateCatalogueId,
        artworkId: firstPhotoId,
      }),
    ).rejects.toMatchObject({ code: "not-found" });
  });
});

// The core directly, without the dispatcher: the argument bag and the verdict
// are the same, but this is the seam a non-MCP caller would use, and it proves
// the tool is only an argument mapper.
describe("readArtworkPhotoFor", () => {
  it("answers the owner the first photo's large Variant by default", async () => {
    const answer = await readArtworkPhotoFor(
      owner.userId,
      catalogueId,
      publicWorkId,
    );
    expect(answer.kind).toBe("image");
    expect(answer.mimeType).toBe("image/webp");
    expect(textOf(answer.data)).toBe("large-first");
  });

  it("answers the photo an explicit entry id names, keeping its index", async () => {
    const answer = await readArtworkPhotoFor(
      owner.userId,
      catalogueId,
      publicWorkId,
      secondPhotoId,
    );
    expect(textOf(answer.data)).toBe("large-second");
    expect(answer.caption).toContain("Photo 2 of 3");
  });

  it("refuses a stranger's Draft with the uniform not-found", async () => {
    await expect(
      readArtworkPhotoFor(stranger.userId, catalogueId, draftWorkId),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });
  });

  it("steps down to medium when the large Variant is absent", async () => {
    const answer = await readArtworkPhotoFor(
      owner.userId,
      catalogueId,
      fallbackWorkId,
    );
    expect(textOf(answer.data)).toBe("medium-fallback");
  });
});

/**
 * The modern (2026-07-28) tools/call envelope: the body's `_meta` carries the
 * revision and the client capabilities, and the same three facts ride the
 * required headers. `mcpHandler.fetch` is called directly with `authInfo` to
 * bypass the token guard — the guard has its own suite, and this one is about
 * what the transport does with the result the dispatcher returned.
 */
function toolsCall(name: string, args: Record<string, unknown>): Request {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

interface McpBody {
  result?: {
    content: Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
    >;
  };
  error?: { code: number; message: string };
}

describe("POST /api/mcp tools/call", () => {
  it("turns the neutral image result into an image block and a caption", async () => {
    const response = await mcpHandler.fetch(
      toolsCall("get_artwork_photo", { catalogueId, artworkId: publicWorkId }),
      {
        authInfo: {
          token: "",
          clientId: "photo-read-suite",
          scopes: ["mcp:read"],
          extra: { sub: owner.userId },
        },
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as McpBody;
    expect(body.error).toBeUndefined();
    const content = body.result?.content ?? [];
    expect(content.map((block) => block.type)).toEqual(["image", "text"]);

    const image = content[0];
    if (image?.type !== "image") throw new Error("expected an image block");
    expect(image.mimeType).toBe("image/webp");
    expect(textOf(image.data)).toBe("large-first");

    const caption = content[1];
    if (caption?.type !== "text") throw new Error("expected a caption block");
    expect(caption.text).toContain("Blue Nude");
    expect(caption.text).toContain("Photo 1 of 3");
  });
});
