import { describe, expect, it } from "vitest";

import {
  defaultPdfSettings,
  resolvePdfSettings,
  type PdfSettings,
} from "@arcula/shared";

import { parseStoredPdfSettings } from "../src/pdfSettingsRead";

/**
 * The one stored-settings rule every read shares. A valid value comes back
 * whole; a null column, an absent value and anything the validator refuses are
 * all `undefined`, so the read omits the key and the resolver prints the
 * defaults. Nothing here throws: a bad column must never break a public page.
 */

const settings = (overrides: Partial<PdfSettings> = {}): PdfSettings => ({
  ...defaultPdfSettings("catalogue"),
  ...overrides,
});

describe("parseStoredPdfSettings", () => {
  it("returns a valid stored value whole", () => {
    const stored = settings({ cover: false, sort: "title" });

    expect(parseStoredPdfSettings(stored, "catalogue")).toEqual(stored);
    expect(
      parseStoredPdfSettings({ sort: "position" }, "selection")?.sort,
    ).toBe("position");
  });

  it("returns undefined for a null column or an absent value", () => {
    expect(parseStoredPdfSettings(null, "catalogue")).toBeUndefined();
    expect(parseStoredPdfSettings(undefined, "catalogue")).toBeUndefined();
  });

  it.each([
    ["an unknown page size", settings({ pageSize: "a3" as never })],
    ["an unknown key", { ...settings(), bleed: true }],
    ["a non-boolean field", settings({ fields: { medium: "on" } as never })],
  ])("ignores %s wholesale", (_label, stored) => {
    expect(parseStoredPdfSettings(stored, "catalogue")).toBeUndefined();
  });

  it("ignores a Catalogue row that names the Selection-only position order", () => {
    const handEdited = settings({ sort: "position" as never });

    // The read omits the key, so the resolver prints the Catalogue defaults
    // rather than repairing just the sort.
    expect(parseStoredPdfSettings(handEdited, "catalogue")).toBeUndefined();
    expect(
      resolvePdfSettings(
        "catalogue",
        parseStoredPdfSettings(handEdited, "catalogue"),
      ),
    ).toEqual(defaultPdfSettings("catalogue"));
  });
});
