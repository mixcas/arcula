// The one pure resolver both PDF exports hand the renderer, tier 1: the
// title, the resolved field set, the page plan and the strings the document
// draws, all as data — no DOM and no react-pdf.
//
// The expected values come from the spec and from the pre-resolver helpers, so
// a null configuration must reproduce today's document exactly.

import { describe, expect, it } from "vitest";

import {
  ARTWORK_FIELD_KEYS,
  resolveArtworkFields,
  type Artwork,
  type ArtworkFieldDeviations,
  type ArtworkFieldStates,
  type ArtworkPhoto,
  type CatalogueKind,
  type PdfSettings,
  resolvePdfSettings,
} from "@arcula/shared";

import {
  buildCataloguePdfPlan,
  type CataloguePdfPage,
} from "@/components/pdf/cataloguePdfPlan";
import {
  artworkPdfFields,
  cataloguePdfFields,
  cataloguePdfTexts,
  pdfTexts,
} from "@/components/pdf/cataloguePdfPreflight";
import { resolvePdfDocument } from "@/components/pdf/pdfDocumentResolver";
import { buildSelectionPdfPlan } from "@/components/pdf/selectionPdfPlan";

const photo = (id: string, order: number): ArtworkPhoto => ({
  id,
  order,
  name: `${id}.jpg`,
  size: 100,
  contentType: "image/jpeg",
  width: 10,
  height: 10,
  original: { url: `/media/${id}`, size: 100, contentType: "image/jpeg" },
  variants: [],
});

const artwork = (id: string, overrides: Partial<Artwork> = {}): Artwork => ({
  id,
  userId: "owner-1",
  catalogueId: "catalogue-1",
  title: id,
  artistName: "Ana",
  photos: [],
  documents: [],
  ...overrides,
});

const everyFieldOn = (): ArtworkFieldStates =>
  Object.fromEntries(
    ARTWORK_FIELD_KEYS.map((field) => [field, true]),
  ) as ArtworkFieldStates;

const everyFieldOff = (): ArtworkFieldStates =>
  Object.fromEntries(
    ARTWORK_FIELD_KEYS.map((field) => [field, false]),
  ) as ArtworkFieldStates;

const sourceEnabled = (
  kind: CatalogueKind,
  deviations: ArtworkFieldDeviations | null,
): ArtworkFieldStates => resolveArtworkFields(kind, deviations).enabled;

const settings = (overrides: Partial<PdfSettings> = {}): PdfSettings => ({
  ...resolvePdfSettings("catalogue", null),
  ...overrides,
});

const plannedArtworkIds = (plan: CataloguePdfPage[]): string[] => {
  const ids = plan.flatMap((page) => {
    if (page.kind === "photo") return [page.artwork.id];
    if (page.kind === "grid") return page.artworks.map((work) => work.id);
    return [];
  });
  return [...new Set(ids)];
};

describe("a null configuration reproduces today's document", () => {
  it("answers the Catalogue's title, fields, plan and texts unchanged", () => {
    const kind: CatalogueKind = "collection";
    const deviations: ArtworkFieldDeviations = { medium: false, notes: false };
    const works = [
      artwork("zulu", { artistName: "Zoe", title: "Zulu" }),
      artwork("alpha", { artistName: "Ana", title: "Alpha" }),
    ];
    const catalogue = {
      name: "Flores Solares",
      kind,
      artworkFields: deviations,
    };

    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: catalogue.name,
      works,
      sourceEnabled: sourceEnabled(kind, deviations),
      settings: null,
    });

    const fields = cataloguePdfFields(catalogue);
    expect(resolved.title).toBe("Flores Solares");
    expect(resolved.fields).toEqual(fields);
    expect(resolved.pages).toEqual(buildCataloguePdfPlan(works));
    expect(resolved.texts).toEqual(
      cataloguePdfTexts(catalogue.name, works, fields),
    );
    expect(resolved.settings).toEqual(resolvePdfSettings("catalogue", null));
  });

  it("answers the Selection's title, fields, plan and texts unchanged", () => {
    const kind: CatalogueKind = "portfolio";
    const deviations: ArtworkFieldDeviations = { serie: true };
    const works = [
      artwork("zulu", { status: "draft", photos: [photo("one", 0)] }),
      artwork("alpha"),
    ];

    const resolved = resolvePdfDocument({
      kind: "selection",
      title: "Winter shortlist",
      works,
      sourceEnabled: sourceEnabled(kind, deviations),
      settings: null,
    });

    const fields = artworkPdfFields(kind, deviations);
    const pages = buildSelectionPdfPlan(works);
    expect(resolved.title).toBe("Winter shortlist");
    expect(resolved.fields).toEqual(fields);
    expect(resolved.pages).toEqual(pages);
    expect(resolved.texts).toEqual(pdfTexts("Winter shortlist", pages, fields));
    expect(resolved.settings).toEqual(resolvePdfSettings("selection", null));
  });
});

describe("the page plan", () => {
  it("keeps a Catalogue to published, live works in artist-then-title order", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [
        artwork("draft", { artistName: "A", status: "draft" }),
        artwork("gone", {
          artistName: "B",
          deletedAt: { seconds: 1, nanoseconds: 0 },
        }),
        artwork("zulu", { artistName: "Zoe", title: "Zulu" }),
        artwork("alpha", { artistName: "Ana", title: "Alpha" }),
      ],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(plannedArtworkIds(resolved.pages)).toEqual(["alpha", "zulu"]);
  });

  it.each([
    ["title", ["new", "undated", "middle", "old"]],
    ["date-desc", ["new", "middle", "old", "undated"]],
    ["date-asc", ["old", "middle", "new", "undated"]],
  ] as const)(
    "orders the Catalogue by %s from its saved settings",
    (sort, expected) => {
      const resolved = resolvePdfDocument({
        kind: "catalogue",
        title: "Flores Solares",
        works: [
          artwork("undated", { artistName: "Zoe", title: "Beta" }),
          artwork("old", {
            artistName: "Ana",
            title: "Zulu",
            dateOfCreation: "circa 1889",
          }),
          artwork("new", {
            artistName: "Bea",
            title: "Alpha",
            dateOfCreation: "1992",
          }),
          artwork("middle", {
            artistName: "Cara",
            title: "Mike",
            dateOfCreation: "1950",
          }),
          artwork("draft", {
            artistName: "Ada",
            title: "Draft",
            dateOfCreation: "2000",
            status: "draft",
          }),
        ],
        sourceEnabled: everyFieldOn(),
        settings: settings({ sort }),
      });

      expect(resolved.settings.sort).toBe(sort);
      expect(plannedArtworkIds(resolved.pages)).toEqual(expected);
    },
  );

  it("keeps a Selection in the curator's order with Drafts included", () => {
    const resolved = resolvePdfDocument({
      kind: "selection",
      title: "Winter shortlist",
      works: [
        artwork("zulu", { artistName: "Zoe" }),
        artwork("draft", { artistName: "Ana", status: "draft" }),
        artwork("gone", {
          artistName: "Bea",
          deletedAt: { seconds: 1, nanoseconds: 0 },
        }),
      ],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(plannedArtworkIds(resolved.pages)).toEqual(["zulu", "draft"]);
  });
});

describe("the cover", () => {
  it("puts the entity's name and description before the planned pages", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      description: "Works from the garden, 1988–1992.",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(resolved.settings.cover).toBe(true);
    expect(resolved.cover).toEqual({
      name: "Flores Solares",
      description: "Works from the garden, 1988–1992.",
    });
    // The cover is a page the document adds, not a page the plan rearranges.
    expect(resolved.pages).toEqual(buildCataloguePdfPlan([artwork("one")]));
    // Its description is drawn, so the fallback font has to cover it.
    expect(resolved.texts).toEqual(
      expect.arrayContaining(["Works from the garden, 1988–1992."]),
    );
  });

  it("keeps the cover page when the description is empty", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(resolved.cover).toEqual({ name: "Flores Solares" });
  });

  it("leaves the cover out when the settings switch it off", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      description: "Works from the garden.",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: settings({ cover: false }),
    });

    expect(resolved.cover).toBeNull();
    expect(resolved.texts).not.toContain("Works from the garden.");
  });
});

describe("the field ceiling", () => {
  it("cannot print a field the source Catalogue disables, even when stored true", () => {
    const source = everyFieldOn();
    source.medium = false;

    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: source,
      settings: settings({ fields: { medium: true } }),
    });

    expect(resolved.enabledFields.medium).toBe(false);
    expect(resolved.fields.left).not.toContain("medium");
  });

  it("prints a source-enabled field unless the PDF hides it", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: settings({ fields: { medium: false } }),
    });

    expect(resolved.enabledFields.medium).toBe(false);
    expect(resolved.fields.left).toEqual(["artistName", "serie"]);
  });

  it("keeps money off unless the PDF explicitly enables it", () => {
    const off = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });
    const on = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: settings({ fields: { acquisitionPrice: true } }),
    });

    expect(off.enabledFields.acquisitionPrice).toBe(false);
    expect(off.enabledFields.currentValue).toBe(false);
    expect(on.enabledFields.acquisitionPrice).toBe(true);
    expect(on.enabledFields.currentValue).toBe(false);
  });

  it("always prints Title and Artist Name, whatever the settings say", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one", { title: "Untitled", artistName: "Ana" })],
      sourceEnabled: everyFieldOn(),
      settings: settings({ fields: everyFieldOff() }),
    });

    expect(resolved.fields.left).toEqual(["artistName"]);
    expect(resolved.texts).toEqual(
      expect.arrayContaining(["Flores Solares", "Untitled", "Ana"]),
    );
  });
});

describe("a Selection's independence from its Catalogue's PDF", () => {
  it("prints the source Catalogue's fields even when the Catalogue PDF hides them", () => {
    const kind: CatalogueKind = "collection";
    const deviations: ArtworkFieldDeviations = { serie: true, medium: true };
    const source = sourceEnabled(kind, deviations);
    const works = [artwork("one")];

    const cataloguePdf = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works,
      sourceEnabled: source,
      settings: settings({ fields: { serie: false, medium: false } }),
    });
    const selectionPdf = resolvePdfDocument({
      kind: "selection",
      title: "VIP",
      works,
      sourceEnabled: source,
      settings: null,
    });

    expect(cataloguePdf.fields.left).toEqual(["artistName"]);
    expect(selectionPdf.fields.left).toEqual(["artistName", "serie", "medium"]);
  });

  it("honours the Selection's own hidden fields", () => {
    const source = everyFieldOn();
    const selectionPdf = resolvePdfDocument({
      kind: "selection",
      title: "VIP",
      works: [artwork("one")],
      sourceEnabled: source,
      settings: {
        ...resolvePdfSettings("selection", null),
        fields: { serie: false },
      },
    });

    expect(selectionPdf.fields.left).not.toContain("serie");
    expect(selectionPdf.fields.left).toContain("medium");
  });
});
