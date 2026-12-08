// The PDF settings contract, tier 1: the shape a stored value must have, the
// defaults an unconfigured entity resolves to, and the field ceiling that makes
// a PDF print fewer fields than its source Catalogue — never more.
//
// The literal tables below are the independent source of truth. A default that
// moves must be changed here on purpose.

import { describe, expect, it } from "vitest";

import {
  ARTWORK_FIELD_KEYS,
  type ArtworkFieldStates,
} from "../src/artworkFields";
import {
  PDF_MONEY_FIELDS,
  defaultPdfSettings,
  isPdfMoneyField,
  resolvePdfFields,
  resolvePdfSettings,
  validatePdfSettings,
  type PdfSettings,
} from "../src/pdfSettings";

const everyFieldOn = (): ArtworkFieldStates =>
  Object.fromEntries(
    ARTWORK_FIELD_KEYS.map((field) => [field, true]),
  ) as ArtworkFieldStates;

const everyFieldOff = (): ArtworkFieldStates =>
  Object.fromEntries(
    ARTWORK_FIELD_KEYS.map((field) => [field, false]),
  ) as ArtworkFieldStates;

const validated = (value: unknown, kind: "catalogue" | "selection") => {
  const result = validatePdfSettings(value, kind);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  if (result.settings === null) throw new Error("expected a settings object");
  return result.settings;
};

describe("the shipped defaults", () => {
  it("resolves a Catalogue to Letter, cover on, contain and artist-then-title", () => {
    expect(defaultPdfSettings("catalogue")).toEqual({
      version: 1,
      pageSize: "letter",
      cover: true,
      crop: "contain",
      sort: "artist-title",
      includeCatalogueName: false,
      fields: {},
    });
  });

  it("resolves a Selection to the curator's position instead", () => {
    // A Selection's order is content, so its default is the stored order and
    // not the Catalogue inventory's alphabetical one.
    expect(defaultPdfSettings("selection")).toEqual({
      version: 1,
      pageSize: "letter",
      cover: true,
      crop: "contain",
      sort: "position",
      includeCatalogueName: false,
      fields: {},
    });
  });

  it("gives every caller its own fields map", () => {
    const first = defaultPdfSettings("catalogue");
    first.fields.medium = false;

    expect(defaultPdfSettings("catalogue").fields).toEqual({});
  });
});

describe("validatePdfSettings", () => {
  it("accepts null: the state of an entity nobody configured", () => {
    expect(validatePdfSettings(null, "catalogue")).toEqual({
      ok: true,
      settings: null,
    });
    expect(validatePdfSettings(null, "selection")).toEqual({
      ok: true,
      settings: null,
    });
  });

  it("fills every absent key with its default", () => {
    expect(validated({}, "catalogue")).toEqual(defaultPdfSettings("catalogue"));
    expect(validated({}, "selection")).toEqual(defaultPdfSettings("selection"));
  });

  it("keeps a supplied value and fills only what is absent", () => {
    expect(
      validated(
        {
          pageSize: "a4",
          cover: false,
          crop: "cover",
          sort: "title",
          includeCatalogueName: true,
          fields: { medium: false },
        },
        "selection",
      ),
    ).toEqual({
      version: 1,
      pageSize: "a4",
      cover: false,
      crop: "cover",
      sort: "title",
      includeCatalogueName: true,
      fields: { medium: false },
    });
  });

  it("gives each parse its own fields map", () => {
    const first = validated({}, "catalogue");
    first.fields.medium = false;

    expect(validated({}, "catalogue").fields).toEqual({});
  });

  it.each([
    ["an unknown top-level key", { bleed: true }],
    ["an unknown page size", { pageSize: "A4" }],
    ["an unknown crop", { crop: "fill" }],
    ["an unknown sort", { sort: "random" }],
    ["the wrong version", { version: 2 }],
    ["a non-boolean cover", { cover: "yes" }],
    ["a non-boolean Catalogue-name flag", { includeCatalogueName: "yes" }],
    ["fields that are not an object", { fields: [] }],
    ["an unknown field key", { fields: { title: true } }],
    ["a non-boolean field value", { fields: { medium: "on" } }],
  ])("rejects %s", (_label, value) => {
    expect(validatePdfSettings(value, "catalogue").ok).toBe(false);
  });

  it("rejects position for a Catalogue but accepts it for a Selection", () => {
    expect(validatePdfSettings({ sort: "position" }, "catalogue").ok).toBe(
      false,
    );
    expect(validated({ sort: "position" }, "selection").sort).toBe("position");
  });

  it("accepts all four Catalogue orders and refuses an unknown one", () => {
    for (const sort of ["artist-title", "title", "date-desc", "date-asc"]) {
      expect(validated({ sort }, "catalogue").sort).toBe(sort);
    }
    expect(validatePdfSettings({ sort: "date" }, "catalogue").ok).toBe(false);
  });

  it("keeps an entry for every field, including the money pair", () => {
    const settings = validated(
      { fields: { acquisitionPrice: true, currentValue: true, notes: false } },
      "catalogue",
    );

    expect(settings?.fields).toEqual({
      acquisitionPrice: true,
      currentValue: true,
      notes: false,
    });
  });
});

describe("resolvePdfSettings", () => {
  it("turns null into the shipped defaults", () => {
    expect(resolvePdfSettings("catalogue", null)).toEqual(
      defaultPdfSettings("catalogue"),
    );
    expect(resolvePdfSettings("selection", null)).toEqual(
      defaultPdfSettings("selection"),
    );
  });

  it("turns an absent key into its default", () => {
    const stored = {
      version: 1,
      pageSize: "a4",
      fields: { medium: false },
    } as PdfSettings;

    expect(resolvePdfSettings("catalogue", stored)).toEqual({
      version: 1,
      pageSize: "a4",
      cover: true,
      crop: "contain",
      sort: "artist-title",
      includeCatalogueName: false,
      fields: { medium: false },
    });
  });

  it("keeps the Catalogue credit for a Selection and forces it off for a Catalogue", () => {
    const credited: PdfSettings = {
      ...defaultPdfSettings("selection"),
      includeCatalogueName: true,
    };

    expect(resolvePdfSettings("selection", credited).includeCatalogueName).toBe(
      true,
    );
    expect(resolvePdfSettings("catalogue", credited).includeCatalogueName).toBe(
      false,
    );
    // A stored value without the key defaults off, so an older saved object
    // still resolves.
    const older = {
      ...defaultPdfSettings("selection"),
    } as Partial<PdfSettings>;
    delete older.includeCatalogueName;
    expect(
      resolvePdfSettings("selection", older as PdfSettings)
        .includeCatalogueName,
    ).toBe(false);
  });
});

describe("the money default", () => {
  it("names exactly Acquisition price and Current price", () => {
    expect([...PDF_MONEY_FIELDS]).toEqual(["acquisitionPrice", "currentValue"]);
    expect(isPdfMoneyField("acquisitionPrice")).toBe(true);
    expect(isPdfMoneyField("currentValue")).toBe(true);
    expect(isPdfMoneyField("acquisitionDate")).toBe(false);
  });

  it("is off when the settings name no field", () => {
    const enabled = resolvePdfFields(everyFieldOn(), null);

    expect(enabled.acquisitionPrice).toBe(false);
    expect(enabled.currentValue).toBe(false);
    expect(enabled.medium).toBe(true);
  });

  it("turns on only when the member explicitly enabled it", () => {
    const enabled = resolvePdfFields(everyFieldOn(), {
      ...defaultPdfSettings("catalogue"),
      fields: { acquisitionPrice: true },
    });

    expect(enabled.acquisitionPrice).toBe(true);
    expect(enabled.currentValue).toBe(false);
  });
});

describe("resolvePdfFields", () => {
  it("cannot print a field the source Catalogue disables", () => {
    const source = everyFieldOn();
    source.medium = false;

    const enabled = resolvePdfFields(source, {
      ...defaultPdfSettings("catalogue"),
      fields: { medium: true },
    });

    expect(enabled.medium).toBe(false);
  });

  it("prints a source-enabled field unless the settings hide it", () => {
    const enabled = resolvePdfFields(everyFieldOn(), {
      ...defaultPdfSettings("catalogue"),
      fields: { medium: false },
    });

    expect(enabled.medium).toBe(false);
    expect(enabled.notes).toBe(true);
  });

  it("lets a later source re-enable reach an untouched PDF", () => {
    const hiddenInSource = resolvePdfFields(
      { ...everyFieldOn(), medium: false },
      null,
    );
    const reEnabled = resolvePdfFields(everyFieldOn(), null);

    expect(hiddenInSource.medium).toBe(false);
    expect(reEnabled.medium).toBe(true);
  });

  it("keeps an explicit hide across a source disable and re-enable", () => {
    const stored = {
      ...defaultPdfSettings("catalogue"),
      fields: { medium: false },
    };

    expect(
      resolvePdfFields({ ...everyFieldOn(), medium: false }, stored).medium,
    ).toBe(false);
    expect(resolvePdfFields(everyFieldOn(), stored).medium).toBe(false);
  });

  it("keeps a stored true for a source-disabled field without printing it", () => {
    const stored = {
      ...defaultPdfSettings("catalogue"),
      fields: { medium: true },
    };

    expect(
      resolvePdfFields({ ...everyFieldOn(), medium: false }, stored).medium,
    ).toBe(false);
    // The same stored entry prints once the source records the field again.
    expect(resolvePdfFields(everyFieldOn(), stored).medium).toBe(true);
  });

  it("resolves every registry key and nothing outside it", () => {
    expect(Object.keys(resolvePdfFields(everyFieldOff(), null)).sort()).toEqual(
      [...ARTWORK_FIELD_KEYS].sort(),
    );
  });
});
