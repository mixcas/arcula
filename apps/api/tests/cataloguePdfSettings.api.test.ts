// A Catalogue's PDF settings over the wire: a whole-object replace any member
// may write, a `null` reset, the stored value and the stamp it landed at, and
// the public read that carries it.
//
// Driven in-process with app.request() against the real stack, so the Zod
// contract, the row and the serializer meet exactly as they do in production.
// The one fact that needs the table itself is the malformed-row read: a bad
// jsonb value must be omitted from the public document, never thrown.

import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  catalogueCollaborators as collaboratorsTable,
  catalogues as cataloguesTable,
} from "@arcula/db";
import {
  defaultPdfSettings,
  resolveArtworkFields,
  resolvePdfFields,
  resolvePdfSettings,
  type Catalogue,
  type CataloguePdfSettingsResponse,
  type PdfSettings,
} from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { err, freshUser, json, req } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

afterAll(async () => {
  await closeDb();
});

const writeAs = (cookies: string, id: string, body: unknown) =>
  req("PUT", `/api/v1/catalogues/${id}/pdf-settings`, {
    cookies,
    body,
  });

const readAs = (cookies: string | undefined, id: string) =>
  req("GET", `/api/v1/catalogues/${id}`, { cookies });

/** The stored column, read straight from the row. */
const storedSettings = async (id: string) => {
  const [row] = await db
    .select({ pdfSettings: cataloguesTable.pdfSettings })
    .from(cataloguesTable)
    .where(eq(cataloguesTable.id, id));
  return row.pdfSettings;
};

const catalogueSettings = (
  overrides: Partial<PdfSettings> = {},
): PdfSettings => ({
  ...defaultPdfSettings("catalogue"),
  ...overrides,
});

describe("PUT /catalogues — the PDF settings write", () => {
  it("stores the whole object and answers it with the stamp", async () => {
    const owner = await freshUser("PdfSettingsOwner");
    const cid = await makeCatalogue(owner.userId);

    const settings = catalogueSettings({
      cover: false,
      pageSize: "a4",
      crop: "cover",
      sort: "date-desc",
      fields: { medium: false, acquisitionPrice: true },
    });
    const saved = await writeAs(owner.cookies, cid, settings);
    expect(saved.status).toBe(200);

    const body = await json<CataloguePdfSettingsResponse>(saved);
    expect(body.pdfSettings).toEqual(settings);
    expect(typeof body.updatedAt.seconds).toBe("number");
    expect(typeof body.updatedAt.nanoseconds).toBe("number");

    // The response's stamp is the row's, which is what the builder's baseline
    // is compared against.
    const member = await json<Catalogue>(await readAs(owner.cookies, cid));
    expect(member.pdfSettings).toEqual(settings);
    expect(member.updatedAt).toEqual(body.updatedAt);
    expect(await storedSettings(cid)).toEqual(settings);
  });

  it("fills absent keys from the shipped defaults instead of storing a partial object", async () => {
    const owner = await freshUser("PdfSettingsPartial");
    const cid = await makeCatalogue(owner.userId);

    const saved = await writeAs(owner.cookies, cid, { cover: false });
    expect(saved.status).toBe(200);
    expect(
      (await json<CataloguePdfSettingsResponse>(saved)).pdfSettings,
    ).toEqual(catalogueSettings({ cover: false }));
  });

  it("carries the stored settings on the public read too", async () => {
    const owner = await freshUser("PdfSettingsPublic");
    const cid = await makeCatalogue(owner.userId, { isPublic: true });
    const settings = catalogueSettings({ cover: false, sort: "title" });

    expect((await writeAs(owner.cookies, cid, settings)).status).toBe(200);

    const visitor = await readAs(undefined, cid);
    expect(visitor.status).toBe(200);
    expect((await json<Catalogue>(visitor)).pdfSettings).toEqual(settings);
  });

  it("resets to the defaults with null, and the public read omits the key", async () => {
    const owner = await freshUser("PdfSettingsReset");
    const cid = await makeCatalogue(owner.userId, { isPublic: true });
    await writeAs(owner.cookies, cid, catalogueSettings({ cover: false }));

    const reset = await writeAs(owner.cookies, cid, null);
    expect(reset.status).toBe(200);
    expect((await json<CataloguePdfSettingsResponse>(reset)).pdfSettings).toBe(
      null,
    );
    expect(await storedSettings(cid)).toBeNull();

    // Absent is how the wire says "never configured": the resolver then
    // applies the defaults. A null key would be a second spelling of it.
    const visitor = await json<Catalogue>(await readAs(undefined, cid));
    expect("pdfSettings" in visitor).toBe(false);
  });

  it("lets a collaborator write, exactly as the owner may", async () => {
    const owner = await freshUser("PdfSettingsShareOwner");
    const mate = await freshUser("PdfSettingsShareMate");
    const cid = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId: cid, userId: mate.userId });
    const settings = catalogueSettings({ sort: "date-asc" });

    const saved = await writeAs(mate.cookies, cid, settings);
    expect(saved.status).toBe(200);
    expect(await storedSettings(cid)).toEqual(settings);
  });

  it("keeps the last write when two members save", async () => {
    const owner = await freshUser("PdfSettingsRaceOwner");
    const mate = await freshUser("PdfSettingsRaceMate");
    const cid = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId: cid, userId: mate.userId });

    await writeAs(owner.cookies, cid, catalogueSettings({ cover: false }));
    const last = catalogueSettings({ cover: true, sort: "title" });
    await writeAs(mate.cookies, cid, last);

    expect(await storedSettings(cid)).toEqual(last);
    expect(
      (await json<Catalogue>(await readAs(owner.cookies, cid))).pdfSettings,
    ).toEqual(last);
  });

  it("refuses a non-member with the ordinary catalogue refusal", async () => {
    const owner = await freshUser("PdfSettingsRefuseOwner");
    const stranger = await freshUser("PdfSettingsRefuseOther");
    const cid = await makeCatalogue(owner.userId, { isPublic: true });

    const refused = await writeAs(
      stranger.cookies,
      cid,
      catalogueSettings({ cover: false }),
    );
    expect(refused.status).toBe(403);
    expect((await err(refused)).code).toBe("forbidden");
    expect(await storedSettings(cid)).toBeNull();
  });

  it("answers not-found for a missing catalogue", async () => {
    const owner = await freshUser("PdfSettingsMissing");
    const missing = await writeAs(
      owner.cookies,
      "AAAAAAAAAAAAAAAAAAAA",
      catalogueSettings(),
    );
    expect(missing.status).toBe(404);
  });

  it("refuses an unknown setting or field with the validation envelope", async () => {
    const owner = await freshUser("PdfSettingsInvalid");
    const cid = await makeCatalogue(owner.userId);

    const unknownKey = await writeAs(owner.cookies, cid, {
      ...catalogueSettings(),
      notASetting: true,
    });
    expect(unknownKey.status).toBe(400);

    const unknownField = await writeAs(owner.cookies, cid, {
      ...catalogueSettings(),
      fields: { notAField: true },
    });
    expect(unknownField.status).toBe(400);

    expect(await storedSettings(cid)).toBeNull();
  });

  it("accepts a stored entry for a field the source currently disables", async () => {
    const owner = await freshUser("PdfSettingsSourceCeiling");
    const cid = await makeCatalogue(owner.userId, {
      kind: "collection",
      artworkFields: { medium: false },
      isPublic: true,
    });
    const settings = catalogueSettings({ fields: { medium: true } });

    const saved = await writeAs(owner.cookies, cid, settings);
    expect(saved.status).toBe(200);
    expect(await storedSettings(cid)).toEqual(settings);
    expect(
      (await json<Catalogue>(await readAs(undefined, cid))).pdfSettings,
    ).toEqual(settings);

    // The wire keeps the choice; the resolver is what makes it print nothing
    // until the source records the field again.
    const source = resolveArtworkFields("collection", {
      medium: false,
    }).enabled;
    expect(resolvePdfFields(source, settings).medium).toBe(false);
    const reEnabled = resolveArtworkFields("collection", {
      medium: true,
    }).enabled;
    expect(resolvePdfFields(reEnabled, settings).medium).toBe(true);
  });

  it("cannot be written through PATCH, which has no PDF key", async () => {
    const owner = await freshUser("PdfSettingsPatch");
    const cid = await makeCatalogue(owner.userId);

    // The update schema drops or refuses an unknown key; either way the column
    // must not move from a settings-tab payload.
    await req("PATCH", `/api/v1/catalogues/${cid}`, {
      cookies: owner.cookies,
      body: catalogueSettings({ cover: false }),
    });
    expect(await storedSettings(cid)).toBeNull();
  });
});

describe("a malformed stored PDF setting", () => {
  it("cannot break the public read: the key is omitted and the read is 200", async () => {
    const owner = await freshUser("PdfSettingsMalformed");
    const cid = await makeCatalogue(owner.userId, { isPublic: true });

    // A hand-edited row, not a shape any write path could produce.
    await db
      .update(cataloguesTable)
      .set({
        pdfSettings: {
          version: 1,
          pageSize: "a3",
          cover: false,
          crop: "contain",
          sort: "artist-title",
          fields: {},
        } as unknown as PdfSettings,
      })
      .where(eq(cataloguesTable.id, cid));

    const visitor = await readAs(undefined, cid);
    expect(visitor.status).toBe(200);
    const body = await json<Catalogue>(visitor);
    expect("pdfSettings" in body).toBe(false);

    // A member's read is the same document, so it is safe for the same reason.
    const member = await readAs(owner.cookies, cid);
    expect(member.status).toBe(200);
    expect("pdfSettings" in (await json<Catalogue>(member))).toBe(false);
  });

  it("ignores a Catalogue row that names the Selection-only position order", async () => {
    const owner = await freshUser("PdfSettingsPosition");
    const cid = await makeCatalogue(owner.userId, { isPublic: true });

    // `position` is invalid for a Catalogue, so the whole value is malformed —
    // and ignored wholesale rather than repaired key by key.
    await db
      .update(cataloguesTable)
      .set({
        pdfSettings: {
          version: 1,
          pageSize: "letter",
          cover: false,
          crop: "contain",
          sort: "position",
          fields: {},
        } as unknown as PdfSettings,
      })
      .where(eq(cataloguesTable.id, cid));

    const visitor = await readAs(undefined, cid);
    expect(visitor.status).toBe(200);
    const body = await json<Catalogue>(visitor);
    expect("pdfSettings" in body).toBe(false);
    expect(resolvePdfSettings("catalogue", body.pdfSettings)).toEqual(
      defaultPdfSettings("catalogue"),
    );
  });
});
