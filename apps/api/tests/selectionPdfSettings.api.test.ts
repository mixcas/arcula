// A Selection's PDF settings over the wire: a whole-object replace any member
// of the source Catalogue may write, a `null` reset, the stored value and the
// stamp it landed at, and the public read that carries it.
//
// Driven in-process with app.request() against the real stack, so the Zod
// contract, the row and the serializer meet exactly as they do in production.
// The one fact that needs the table itself is the malformed-row read: a bad
// jsonb value must be omitted from the public document, never thrown.

import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  catalogueCollaborators as collaboratorsTable,
  selections as selectionsTable,
} from "@arcula/db";
import {
  defaultPdfSettings,
  type PdfSettings,
  type Selection,
  type SelectionPdfSettingsResponse,
  type SelectionPublicRead,
} from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { err, freshUser, json, req } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

afterAll(async () => {
  await closeDb();
});

type Account = { cookies: string; userId: string };

const createSelection = async (
  account: Account,
  catalogueId: string,
  name = "Winter shortlist",
  isPublic = true,
): Promise<Selection> => {
  const res = await req(
    "POST",
    `/api/v1/catalogues/${catalogueId}/selections`,
    {
      cookies: account.cookies,
      body: { name, isPublic },
    },
  );
  expect(res.status).toBe(201);
  return await json<Selection>(res);
};

const settingsPath = (catalogueId: string, selectionId: string) =>
  `/api/v1/catalogues/${catalogueId}/selections/${selectionId}/pdf-settings`;

const writeAs = (
  cookies: string,
  catalogueId: string,
  selectionId: string,
  body: unknown,
) => req("PUT", settingsPath(catalogueId, selectionId), { cookies, body });

const readMember = (
  cookies: string,
  catalogueId: string,
  selectionId: string,
) =>
  req("GET", `/api/v1/catalogues/${catalogueId}/selections/${selectionId}`, {
    cookies,
  });

const readPublic = (selectionId: string) =>
  req("GET", `/api/v1/selections/${selectionId}`);

/** The stored column, read straight from the row. */
const storedSettings = async (selectionId: string) => {
  const [row] = await db
    .select({ pdfSettings: selectionsTable.pdfSettings })
    .from(selectionsTable)
    .where(eq(selectionsTable.id, selectionId));
  return row.pdfSettings;
};

const selectionSettings = (
  overrides: Partial<PdfSettings> = {},
): PdfSettings => ({
  ...defaultPdfSettings("selection"),
  ...overrides,
});

describe("PUT …/selections/:id/pdf-settings — the PDF settings write", () => {
  it("stores the whole object and answers it with the stamp", async () => {
    const owner = await freshUser("SelectionPdfOwner");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);

    const settings = selectionSettings({
      cover: false,
      pageSize: "a4",
      crop: "cover",
      sort: "title",
      includeCatalogueName: true,
      fields: { medium: false, acquisitionPrice: true },
    });
    const saved = await writeAs(owner.cookies, cid, selection.id, settings);
    expect(saved.status).toBe(200);

    const body = await json<SelectionPdfSettingsResponse>(saved);
    expect(body.pdfSettings).toEqual(settings);
    expect(typeof body.updatedAt.seconds).toBe("number");
    expect(typeof body.updatedAt.nanoseconds).toBe("number");

    const member = await json<Selection>(
      await readMember(owner.cookies, cid, selection.id),
    );
    expect(member.pdfSettings).toEqual(settings);
    expect(member.updatedAt).toEqual(body.updatedAt);
    expect(await storedSettings(selection.id)).toEqual(settings);
  });

  it("fills absent keys from the Selection's defaults, including position", async () => {
    const owner = await freshUser("SelectionPdfPartial");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);

    const saved = await writeAs(owner.cookies, cid, selection.id, {
      cover: false,
    });
    expect(saved.status).toBe(200);
    expect(
      (await json<SelectionPdfSettingsResponse>(saved)).pdfSettings,
    ).toEqual(selectionSettings({ cover: false }));
  });

  it("carries the stored settings on the public read too", async () => {
    const owner = await freshUser("SelectionPdfPublic");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);
    const settings = selectionSettings({ cover: false, sort: "date-desc" });

    expect(
      (await writeAs(owner.cookies, cid, selection.id, settings)).status,
    ).toBe(200);

    const visitor = await readPublic(selection.id);
    expect(visitor.status).toBe(200);
    const body = await json<SelectionPublicRead>(visitor);
    expect(body.selection.pdfSettings).toEqual(settings);
    expect(body.selection.name).toBe("Winter shortlist");
  });

  it("resets to the defaults with null, and the public read omits the key", async () => {
    const owner = await freshUser("SelectionPdfReset");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);
    await writeAs(
      owner.cookies,
      cid,
      selection.id,
      selectionSettings({ cover: false }),
    );

    const reset = await writeAs(owner.cookies, cid, selection.id, null);
    expect(reset.status).toBe(200);
    expect(
      (await json<SelectionPdfSettingsResponse>(reset)).pdfSettings,
    ).toBeNull();
    expect(await storedSettings(selection.id)).toBeNull();

    const visitor = await json<SelectionPublicRead>(
      await readPublic(selection.id),
    );
    expect("pdfSettings" in visitor.selection).toBe(false);
  });

  it("lets a collaborator write, exactly as the owner may", async () => {
    const owner = await freshUser("SelectionPdfShareOwner");
    const mate = await freshUser("SelectionPdfShareMate");
    const cid = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId: cid, userId: mate.userId });
    const selection = await createSelection(owner, cid);
    const settings = selectionSettings({ sort: "date-asc" });

    const saved = await writeAs(mate.cookies, cid, selection.id, settings);
    expect(saved.status).toBe(200);
    expect(await storedSettings(selection.id)).toEqual(settings);
  });

  it("keeps the last write when two members save", async () => {
    const owner = await freshUser("SelectionPdfRaceOwner");
    const mate = await freshUser("SelectionPdfRaceMate");
    const cid = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId: cid, userId: mate.userId });
    const selection = await createSelection(owner, cid);

    await writeAs(
      owner.cookies,
      cid,
      selection.id,
      selectionSettings({ cover: false }),
    );
    const last = selectionSettings({ cover: true, sort: "title" });
    await writeAs(mate.cookies, cid, selection.id, last);

    expect(await storedSettings(selection.id)).toEqual(last);
    expect(
      (
        await json<Selection>(
          await readMember(owner.cookies, cid, selection.id),
        )
      ).pdfSettings,
    ).toEqual(last);
  });

  it("refuses a stranger with the Selection's not-found, hiding that it exists", async () => {
    const owner = await freshUser("SelectionPdfRefuseOwner");
    const stranger = await freshUser("SelectionPdfRefuseOther");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);

    const refused = await writeAs(
      stranger.cookies,
      cid,
      selection.id,
      selectionSettings({ cover: false }),
    );
    expect(refused.status).toBe(404);
    expect((await err(refused)).code).toBe("not-found");
    expect(await storedSettings(selection.id)).toBeNull();
  });

  it("answers not-found for a Selection that is not in the Catalogue", async () => {
    const owner = await freshUser("SelectionPdfMissing");
    const cid = await makeCatalogue(owner.userId);
    const otherCid = await makeCatalogue(owner.userId);
    const other = await createSelection(owner, otherCid);

    const missing = await writeAs(
      owner.cookies,
      cid,
      other.id,
      selectionSettings(),
    );
    expect(missing.status).toBe(404);
  });

  it("refuses an unknown setting or field with the validation envelope", async () => {
    const owner = await freshUser("SelectionPdfInvalid");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);

    const unknownKey = await writeAs(owner.cookies, cid, selection.id, {
      ...selectionSettings(),
      notASetting: true,
    });
    expect(unknownKey.status).toBe(400);

    const unknownField = await writeAs(owner.cookies, cid, selection.id, {
      ...selectionSettings(),
      fields: { notAField: true },
    });
    expect(unknownField.status).toBe(400);

    expect(await storedSettings(selection.id)).toBeNull();
  });
});

describe("a malformed stored Selection PDF setting", () => {
  it("cannot break the public read: the key is omitted and the read is 200", async () => {
    const owner = await freshUser("SelectionPdfMalformed");
    const cid = await makeCatalogue(owner.userId);
    const selection = await createSelection(owner, cid);

    // A hand-edited row, not a shape any write path could produce.
    await db
      .update(selectionsTable)
      .set({
        pdfSettings: {
          version: 1,
          pageSize: "a3",
          cover: false,
          crop: "contain",
          sort: "position",
          fields: {},
        } as unknown as PdfSettings,
      })
      .where(eq(selectionsTable.id, selection.id));

    const visitor = await readPublic(selection.id);
    expect(visitor.status).toBe(200);
    const body = await json<SelectionPublicRead>(visitor);
    expect("pdfSettings" in body.selection).toBe(false);

    const member = await readMember(owner.cookies, cid, selection.id);
    expect(member.status).toBe(200);
    expect("pdfSettings" in (await json<Selection>(member))).toBe(false);
  });
});
