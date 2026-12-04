// API integration: the pre-SPA redirect for legacy page addresses.
//
// The same process that serves /api/v1 and the built app answers an old
// `{slug}-{32-hex-id}` page URL with a permanent redirect before the SPA can
// run, so a cached bundle never calls the API with a retired id. The suite
// drives the real app in-process against the local Postgres, and the dist tree
// is a throwaway fixture (the same lifecycle as spa.api.test.ts).
//
// The existence rule is asserted as behaviour: a redirect happens only when a
// row already carries the derived short id. A row left at its long id proves
// the middleware checks the target, not the old address, and therefore falls
// through unchanged before the production rename.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  artworks as artworksTable,
  catalogues as cataloguesTable,
} from "@arcula/db";
import { shortIdFromLegacy } from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { req } from "./helpers/api";

const INDEX = "<html>LEGACY-REDIRECT-INDEX</html>";

let distDir: string;

beforeAll(async () => {
  distDir = await mkdtemp(join(tmpdir(), "arcula-legacy-redirect-"));
  await writeFile(join(distDir, "index.html"), INDEX);
  process.env.WEB_DIST = distDir;
});

afterAll(async () => {
  delete process.env.WEB_DIST;
  await rm(distDir, { recursive: true, force: true });
  await closeDb();
});

/** A 32-lowercase-hex id, the shape the production legacy rows carry. */
const legacyId = (): string => crypto.randomUUID().replace(/-/g, "");

/** Insert a Catalogue whose id is the redirect target. */
async function insertCatalogue(id: string): Promise<void> {
  await db.insert(cataloguesTable).values({
    id,
    userId: `owner-${id}`,
    mediaNamespaceId: `owner-${id}`,
    name: "Flores Solares",
    kind: "collection",
    isPublic: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/** Insert an Artwork whose id is the redirect target. */
async function insertArtwork(id: string, catalogueId: string): Promise<void> {
  await db.insert(artworksTable).values({
    id,
    userId: `owner-${catalogueId}`,
    catalogueId,
    title: "Untitled",
    artistName: "Test Artist",
    status: "published",
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/** The app shell a request that did not redirect answers. */
async function expectShell(path: string): Promise<Response> {
  const res = await req("GET", path);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(INDEX);
  expect(res.headers.get("location")).toBeNull();
  return res;
}

describe("legacy page addresses", () => {
  it("redirects a legacy Catalogue page to the short address, keeping slug and query", async () => {
    const legacy = legacyId();
    const short = shortIdFromLegacy(legacy);
    await insertCatalogue(short);

    const res = await req(
      "GET",
      `/catalogue/flores-solares-${legacy}?view=grid&page=2`,
    );

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/catalogue/flores-solares-${short}?view=grid&page=2`,
    );
  });

  it("rewrites both segments of a legacy Artwork page", async () => {
    const legacyCat = legacyId();
    const legacyArt = legacyId();
    const shortCat = shortIdFromLegacy(legacyCat);
    const shortArt = shortIdFromLegacy(legacyArt);
    await insertCatalogue(shortCat);
    await insertArtwork(shortArt, shortCat);

    const res = await req(
      "GET",
      `/catalogue/flores-solares-${legacyCat}/artwork/untitled-${legacyArt}`,
    );

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/catalogue/flores-solares-${shortCat}/artwork/untitled-${shortArt}`,
    );
  });

  it("redirects the bare-id form to the bare short id", async () => {
    const legacy = legacyId();
    const short = shortIdFromLegacy(legacy);
    await insertCatalogue(short);

    const res = await req("GET", `/catalogue/${legacy}`);

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`/catalogue/${short}`);
  });

  it("redirects a legacy Catalogue PDF address", async () => {
    const legacy = legacyId();
    const short = shortIdFromLegacy(legacy);
    await insertCatalogue(short);

    const res = await req("GET", `/catalogue/flores-solares-${legacy}/pdf`);

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/catalogue/flores-solares-${short}/pdf`,
    );
  });

  it("redirects a legacy manage Catalogue path, including its deeper tab", async () => {
    const legacy = legacyId();
    const short = shortIdFromLegacy(legacy);
    await insertCatalogue(short);

    const res = await req(
      "GET",
      `/manage/catalogue/flores-solares-${legacy}/settings/access`,
    );

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/manage/catalogue/flores-solares-${short}/settings/access`,
    );
  });

  it("rewrites both segments of a legacy manage Artwork path", async () => {
    const legacyCat = legacyId();
    const legacyArt = legacyId();
    const shortCat = shortIdFromLegacy(legacyCat);
    const shortArt = shortIdFromLegacy(legacyArt);
    await insertCatalogue(shortCat);
    await insertArtwork(shortArt, shortCat);

    const res = await req(
      "GET",
      `/manage/catalogue/flores-solares-${legacyCat}/artwork/untitled-${legacyArt}`,
    );

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/manage/catalogue/flores-solares-${shortCat}/artwork/untitled-${shortArt}`,
    );
  });

  it("falls through to the shell when only the old long id exists", async () => {
    // The row is still at its legacy id: the derived short target does not
    // exist, so a 308 would be a dead address before the production rename.
    const legacy = legacyId();
    await insertCatalogue(legacy);

    await expectShell(`/catalogue/flores-solares-${legacy}`);
  });

  it("falls through unchanged when only some legacy segments resolve", async () => {
    // The Catalogue target exists but the Artwork target does not, so the
    // request must not be rewritten into a half-fixed address.
    const legacyCat = legacyId();
    const legacyArt = legacyId();
    await insertCatalogue(shortIdFromLegacy(legacyCat));

    await expectShell(
      `/catalogue/flores-solares-${legacyCat}/artwork/untitled-${legacyArt}`,
    );
  });

  it("falls through when the target Artwork belongs to another Catalogue", async () => {
    // Both derived rows exist, but the Artwork is another Catalogue's. A
    // redirect here would hand the visitor a different page's address.
    const legacyCat = legacyId();
    const legacyArt = legacyId();
    const shortCat = shortIdFromLegacy(legacyCat);
    const shortArt = shortIdFromLegacy(legacyArt);
    const otherCat = shortIdFromLegacy(legacyId());
    await insertCatalogue(shortCat);
    await insertCatalogue(otherCat);
    await insertArtwork(shortArt, otherCat);

    await expectShell(
      `/catalogue/flores-solares-${legacyCat}/artwork/untitled-${legacyArt}`,
    );
  });

  it("leaves a current short address untouched", async () => {
    const short = shortIdFromLegacy(legacyId());
    await insertCatalogue(short);

    await expectShell(`/catalogue/flores-solares-${short}`);
  });

  it("does not redirect a non-page path", async () => {
    const res = await req("GET", "/api/health");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers a HEAD request with the same permanent redirect and no body", async () => {
    const legacy = legacyId();
    const short = shortIdFromLegacy(legacy);
    await insertCatalogue(short);

    const res = await req("HEAD", `/catalogue/flores-solares-${legacy}`);

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(
      `/catalogue/flores-solares-${short}`,
    );
    expect(await res.text()).toBe("");
  });

  it("only redirects GET and HEAD", async () => {
    const legacy = legacyId();
    await insertCatalogue(shortIdFromLegacy(legacy));

    const res = await req("POST", `/catalogue/flores-solares-${legacy}`);

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});
