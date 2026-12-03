// `add_photo_from_url` at the dispatcher seam: a verified user id and an
// argument bag in, the work as it now reads out — or a named refusal.
//
// This suite covers every refusal that happens before a socket is opened:
// membership, a missing or Deleted work, the ten-photo cap, and the URL policy
// (scheme, credentials, a private literal and a hostname that resolves private).
// The success path cannot run here, and should not: the real guard rightly
// refuses the loopback address any local fixture would use. It runs at the two
// seams below the tool — `remoteImageFetch.test.ts` for the request path and
// `remoteImageIngest.test.ts` for the pipeline and append.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworkPhotos as artworkPhotosTable,
  artworks as artworksTable,
  catalogueCollaborators as collaboratorsTable,
} from "@arcula/db";
import { MAX_ARTWORK_PHOTOS, type ArtworkRead } from "@arcula/shared";
import { eq } from "drizzle-orm";
import { AGENT_WRITE_CAPACITY } from "../src/agentLimiter";
import { closeDb, db } from "../src/db";
import { ApiError } from "../src/errors";
import { dispatchTool } from "../src/mcp/dispatcher";
import { tools } from "../src/mcp/registry";
import { freshUser, uuid } from "./helpers/api";
import { makeArtwork, makeCatalogue } from "./helpers/fixtures";

const call = async (
  userId: string,
  name: string,
  args: unknown,
): Promise<unknown> => dispatchTool({ userId, name, args });

const add = async (
  userId: string,
  catalogueId: string,
  artworkId: string,
  url: string,
  name?: string,
): Promise<ArtworkRead> =>
  (await call(userId, "add_photo_from_url", {
    catalogueId,
    artworkId,
    url,
    ...(name === undefined ? {} : { name }),
  })) as ArtworkRead;

const fieldsOf = (error: ApiError): Record<string, string> =>
  (error.details as { fields?: Record<string, string> } | undefined)?.fields ??
  {};

const refusalOf = async (run: Promise<unknown>): Promise<ApiError> => {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("The tool admitted what the test expected it to refuse");
};

const photoCount = async (artworkId: string): Promise<number> =>
  (
    await db
      .select({ id: artworkPhotosTable.id })
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.artworkId, artworkId))
  ).length;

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

let owner: { email: string; cookies: string; userId: string };
let collaborator: { email: string; cookies: string; userId: string };
let stranger: { email: string; cookies: string; userId: string };
let ownedId = "";
let sharedId = "";

beforeAll(async () => {
  owner = await freshUser("UrlToolOwner");
  collaborator = await freshUser("UrlToolCollaborator");
  stranger = await freshUser("UrlToolStranger");
  ownedId = await makeCatalogue(owner.userId, { name: "URL Tool Owned" });
  sharedId = await makeCatalogue(owner.userId, { name: "URL Tool Shared" });
  await db
    .insert(collaboratorsTable)
    .values({ catalogueId: sharedId, userId: collaborator.userId });
});

afterAll(async () => {
  await closeDb();
});

describe("add_photo_from_url", () => {
  it("lets the owner and a Collaborator through membership, and refuses a non-member", async () => {
    const ownerWork = await makeArtwork(owner.userId, sharedId);
    const collaboratorWork = await makeArtwork(owner.userId, sharedId);

    // Both members pass the membership verdict and then hit the URL guard:
    // the refusal is about the address, not access.
    for (const [userId, artworkId] of [
      [owner.userId, ownerWork],
      [collaborator.userId, collaboratorWork],
    ] as const) {
      const error = await refusalOf(
        add(userId, sharedId, artworkId, "https://127.0.0.1/photo.jpg"),
      );
      expect(error.code).toBe("validation");
      expect(fieldsOf(error).url).toBe("private address");
    }

    const strangerError = await refusalOf(
      add(stranger.userId, sharedId, ownerWork, "https://127.0.0.1/photo.jpg"),
    );
    expect(strangerError.code).toBe("forbidden");
    expect(await photoCount(ownerWork)).toBe(0);
  });

  it("keeps membership the first verdict for a non-member, whatever the URL", async () => {
    const artworkId = await makeArtwork(owner.userId, sharedId);

    for (const url of [
      "not a url",
      "http://images.example.test/photo.jpg",
      "https://images.example.test/photo.jpg",
    ]) {
      const error = await refusalOf(
        add(stranger.userId, sharedId, artworkId, url),
      );
      expect(error.code).toBe("forbidden");
      expect(error.message).toBe("You do not have access to this catalogue");
    }
    expect(await photoCount(artworkId)).toBe(0);
  });

  it("refuses a missing or Deleted work as not-found", async () => {
    const deletedWork = await makeArtwork(owner.userId, ownedId);
    await db
      .update(artworksTable)
      .set({ deletedAt: new Date() })
      .where(eq(artworksTable.id, deletedWork));

    await expect(
      add(owner.userId, ownedId, deletedWork, "https://127.0.0.1/photo.jpg"),
    ).rejects.toMatchObject({
      code: "not-found",
      message: "The artwork does not exist",
    });

    await expect(
      add(owner.userId, ownedId, uuid(), "https://127.0.0.1/photo.jpg"),
    ).rejects.toMatchObject({ code: "not-found" });
    expect(await photoCount(deletedWork)).toBe(0);
  });

  it("checks the ten-photo cap before fetching", async () => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    await insertPhotoRows(artworkId, MAX_ARTWORK_PHOTOS);

    // A resolvable-but-private host: if the fetch were attempted first the
    // failure would name the address, not the sequence.
    const error = await refusalOf(
      add(owner.userId, ownedId, artworkId, "https://localhost/photo.jpg"),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("photos");
    expect(await photoCount(artworkId)).toBe(MAX_ARTWORK_PHOTOS);
  });

  it.each([
    ["http://images.example.test/photo.jpg", "unsupported scheme"],
    ["data:image/jpeg;base64,AAAA", "unsupported scheme"],
    ["file:///etc/passwd", "unsupported scheme"],
    ["not a url", "invalid"],
    ["https://user:secret@images.example.test/photo.jpg", "credentials"],
    ["https://127.0.0.1/photo.jpg", "private address"],
    ["https://[::1]/photo.jpg", "private address"],
    ["https://localhost/photo.jpg", "private address"],
  ])("refuses %s before any image is attached", async (url, field) => {
    const artworkId = await makeArtwork(owner.userId, ownedId);
    const error = await refusalOf(add(owner.userId, ownedId, artworkId, url));
    expect(error.code).toBe("validation");
    expect(fieldsOf(error).url).toBe(field);
    expect(await photoCount(artworkId)).toBe(0);
  });

  it("spends one write before the tool runs", async () => {
    const busy = await freshUser("UrlToolBusy");
    const catalogueId = await makeCatalogue(busy.userId, { name: "Busy URL" });
    const artworkId = await makeArtwork(busy.userId, catalogueId);
    for (let i = 0; i < AGENT_WRITE_CAPACITY; i += 1) {
      await call(busy.userId, "update_catalogue", {
        catalogueId,
        name: `Write ${i}`,
      });
    }

    await expect(
      add(busy.userId, catalogueId, artworkId, "https://127.0.0.1/photo.jpg"),
    ).rejects.toMatchObject({ code: "rate-limited", status: 429 });
  });
});

describe("the tool surface", () => {
  it("lists the URL attach with one write and the guard's prompt text", () => {
    const tool = tools.find(
      (candidate) => candidate.name === "add_photo_from_url",
    );
    expect(tool).toBeDefined();
    expect(tool?.write).toBe(true);

    expect(tool?.description).toMatch(/https:/);
    expect(tool?.description).toMatch(/direct/i);
    expect(tool?.description).toMatch(/redirect/i);
    expect(tool?.description).toMatch(/public address/i);
    expect(tool?.description).toMatch(/last/i);
    expect(tool?.description).toMatch(/one write/i);

    const create = tools.find(
      (candidate) => candidate.name === "create_artwork",
    );
    expect(create?.description).toMatch(/add_photo_from_url/);
  });
});
