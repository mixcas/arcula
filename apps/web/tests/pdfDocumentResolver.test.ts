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
  resolvePdfFields,
  resolvePdfSettings,
  type Artwork,
  type ArtworkFieldDeviations,
  type ArtworkFieldStates,
  type ArtworkPhoto,
  type CatalogueKind,
  type PdfSettings,
} from "@arcula/shared";

import {
  buildCataloguePdfPlan,
  type CataloguePdfPage,
} from "@/components/pdf/cataloguePdfPlan";
import {
  pdfTexts,
  printedArtworkFields,
} from "@/components/pdf/cataloguePdfPreflight";
import {
  PDF_PHOTO_FLOOR,
  photoMetadataLineCapacity,
} from "@/components/pdf/pdfGeometry";
import { resolvePdfDocument } from "@/components/pdf/pdfDocumentResolver";
import type { PdfPageLayout } from "@/components/pdf/pdfPageLayout";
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

/** The rows the shipped default settings print from a source's fields. */
const printedFields = (
  kind: CatalogueKind,
  deviations: ArtworkFieldDeviations | null,
) =>
  printedArtworkFields(resolvePdfFields(sourceEnabled(kind, deviations), null));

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

/** The works a resolved document's rendered pages name, in reading order. */
const renderedArtworkIds = (pages: PdfPageLayout[]): string[] => {
  const ids = pages.flatMap((page) => {
    if (page.kind === "photo" || page.kind === "metadata") {
      return [page.artwork.id];
    }
    if (page.kind === "grid") return page.cells.map((cell) => cell.artwork.id);
    return [];
  });
  return [...new Set(ids)];
};

/** Every line one rendered page draws as metadata, left column then right. */
const pageLines = (page: PdfPageLayout): string[] => {
  if (page.kind === "photo" || page.kind === "metadata") {
    return page.metadata.columns.flat().map((line) => line.text);
  }
  if (page.kind === "grid") {
    return page.cells.flatMap((cell) => cell.lines.map((line) => line.text));
  }
  return [];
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

    const fields = printedFields(kind, deviations);
    expect(resolved.title).toBe("Flores Solares");
    expect(resolved.fields).toEqual(fields);
    expect(renderedArtworkIds(resolved.pages)).toEqual(["alpha", "zulu"]);
    expect(resolved.texts).toEqual(
      pdfTexts(catalogue.name, buildCataloguePdfPlan(works), fields),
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

    const fields = printedFields(kind, deviations);
    const pages = buildSelectionPdfPlan(works);
    expect(resolved.title).toBe("Winter shortlist");
    expect(resolved.fields).toEqual(fields);
    expect(renderedArtworkIds(resolved.pages)).toEqual(
      plannedArtworkIds(pages),
    );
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

    expect(renderedArtworkIds(resolved.pages)).toEqual(["alpha", "zulu"]);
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

    expect(renderedArtworkIds(resolved.pages)).toEqual(["zulu", "draft"]);
  });

  it("credits the Catalogue's name only when a Selection asks for it", () => {
    const facts = {
      kind: "selection" as const,
      title: "Winter shortlist",
      catalogueName: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
    };

    const off = resolvePdfDocument({ ...facts, settings: null });
    expect(off.catalogueName).toBeUndefined();
    expect(off.cover).toEqual({ name: "Winter shortlist" });
    expect(off.texts).not.toContain("Flores Solares");

    const on = resolvePdfDocument({
      ...facts,
      settings: {
        ...resolvePdfSettings("selection", null),
        includeCatalogueName: true,
      },
    });
    expect(on.catalogueName).toBe("Flores Solares");
    expect(on.cover).toEqual({
      name: "Winter shortlist",
      catalogueName: "Flores Solares",
    });
    expect(on.texts).toContain("Flores Solares");
  });

  it("never credits a name on a Catalogue, even with a stray stored flag", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Inventory",
      catalogueName: "Someone else",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: {
        ...resolvePdfSettings("catalogue", null),
        includeCatalogueName: true,
      },
    });

    expect(resolved.catalogueName).toBeUndefined();
    expect(resolved.cover).toEqual({ name: "Inventory" });
  });

  it("prints a Selection in its saved sort without changing the stored order", () => {
    const works = [
      artwork("zulu", {
        artistName: "Zoe",
        title: "Zulu",
        dateOfCreation: "1889",
      }),
      artwork("alpha", {
        artistName: "Ana",
        title: "Alpha",
        dateOfCreation: "1992",
      }),
    ];

    const resolved = resolvePdfDocument({
      kind: "selection",
      title: "Winter shortlist",
      works,
      sourceEnabled: everyFieldOn(),
      settings: {
        ...resolvePdfSettings("selection", null),
        sort: "date-desc",
      },
    });

    expect(resolved.settings.sort).toBe("date-desc");
    expect(renderedArtworkIds(resolved.pages)).toEqual(["alpha", "zulu"]);
    expect(works.map((work) => work.id)).toEqual(["zulu", "alpha"]);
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
    expect(renderedArtworkIds(resolved.pages)).toEqual(["one"]);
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
    expect(resolved.fields.rows).not.toContain("medium");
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
    expect(resolved.fields.rows).toEqual([
      "title",
      "artistName",
      "serie",
      "dateOfCreation",
      "dimensions",
      "editions",
      "acquisitionDate",
      "placeOfOrigin",
      "provenance",
      "notes",
      "condition",
      "availability",
    ]);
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

    expect(resolved.fields.rows).toEqual(["title", "artistName"]);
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

    expect(cataloguePdf.fields.rows).not.toContain("serie");
    expect(cataloguePdf.fields.rows).not.toContain("medium");
    expect(selectionPdf.fields.rows).toEqual(
      expect.arrayContaining(["serie", "medium"]),
    );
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

    expect(selectionPdf.fields.rows).not.toContain("serie");
    expect(selectionPdf.fields.rows).toContain("medium");
  });

  it("prints different field sets from the same source for each document", () => {
    const source = everyFieldOn();
    // The same source records every field; each document chose its own set.
    const cataloguePdf = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [filledWork()],
      sourceEnabled: source,
      settings: settings({ fields: { notes: false, acquisitionPrice: true } }),
    });
    const selectionPdf = resolvePdfDocument({
      kind: "selection",
      title: "Flores Solares",
      works: [filledWork()],
      sourceEnabled: source,
      settings: {
        ...resolvePdfSettings("selection", null),
        fields: { medium: false, currentValue: true },
      },
    });

    expect(cataloguePdf.fields.rows).toEqual(
      expect.arrayContaining(["medium", "acquisitionPrice"]),
    );
    expect(cataloguePdf.fields.rows).not.toContain("notes");
    expect(selectionPdf.fields.rows).toEqual(
      expect.arrayContaining(["notes", "currentValue"]),
    );
    expect(selectionPdf.fields.rows).not.toContain("medium");
    expect(cataloguePdf.fields.rows).not.toEqual(selectionPdf.fields.rows);
  });
});

/** Every field with a printed value, on one photo work. */
const filledWork = (overrides: Partial<Artwork> = {}): Artwork =>
  artwork("filled", {
    title: "Estudio en rojo",
    artistName: "María López",
    serie: "Rojo",
    dateOfCreation: "2024",
    medium: "Oil",
    dimensions: "100 × 80 cm",
    editions: "3/5",
    acquisitionDate: "2021-04-02",
    acquisitionPrice: "1.200 €",
    placeOfOrigin: "Madrid",
    provenance: "Galería Sur",
    notes: "Signed on the verso",
    condition: "Good",
    currentValue: "2.400 €",
    availability: "on-consignment",
    photos: [photo("p-one", 0)],
    ...overrides,
  });

const everyRowOn = (): Partial<PdfSettings> => ({
  fields: Object.fromEntries(ARTWORK_FIELD_KEYS.map((field) => [field, true])),
});

describe("the derived page geometry", () => {
  it("derives Letter's numbers from the default page size", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(resolved.geometry.pageSize).toBe("letter");
    expect(resolved.geometry.width).toBe(612);
    expect(resolved.geometry.height).toBe(792);
    expect(resolved.geometry.columnWidth).toBe(234);
  });

  it("derives A4's numbers when the settings name it", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [artwork("one")],
      sourceEnabled: everyFieldOn(),
      settings: settings({ pageSize: "a4" }),
    });

    expect(resolved.geometry.pageSize).toBe("a4");
    expect(resolved.geometry.width).toBeCloseTo(595.28, 2);
    expect(resolved.geometry.height).toBeCloseTo(841.89, 2);
    expect(resolved.geometry.columnWidth).not.toBe(
      resolvePdfDocument({
        kind: "catalogue",
        title: "Elsewhere",
        works: [],
        sourceEnabled: everyFieldOn(),
        settings: null,
      }).geometry.columnWidth,
    );
  });
});

describe("the printable metadata", () => {
  it("reflows every row into two columns in registry order, Title leading", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [filledWork()],
      sourceEnabled: everyFieldOn(),
      settings: settings(everyRowOn()),
    });

    const page = resolved.pages.find((entry) => entry.kind === "photo");
    expect(page?.kind).toBe("photo");
    if (page?.kind !== "photo") return;

    expect(page.metadata.columns[0][0].text).toBe("Estudio en rojo");
    expect(page.metadata.columns[0][1].text).toBe("María López");
    // Two columns read down the left, then down the right, in registry order.
    expect(page.metadata.columns[0]).toHaveLength(8);
    expect(page.metadata.columns[1][0].text).toBe("1.200 €");
    expect(pageLines(page)).toEqual([
      "Estudio en rojo",
      "María López",
      "Rojo",
      "2024",
      "Oil",
      "100 × 80 cm",
      "3/5",
      "2021-04-02",
      "1.200 €",
      "Madrid",
      "Galería Sur",
      "Signed on the verso",
      "Good",
      "2.400 €",
      "On consignment",
    ]);
  });

  it("shrinks the image area as the metadata grows, never below the floor", () => {
    const sparse = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [filledWork()],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });
    const verbose = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [filledWork()],
      sourceEnabled: everyFieldOn(),
      settings: settings(everyRowOn()),
    });

    const sparsePhoto = sparse.pages[0];
    const verbosePhoto = verbose.pages[0];
    expect(sparsePhoto.kind).toBe("photo");
    expect(verbosePhoto.kind).toBe("photo");
    if (sparsePhoto.kind !== "photo" || verbosePhoto.kind !== "photo") return;

    expect(verbosePhoto.metadata.lineCount).toBeGreaterThan(
      sparsePhoto.metadata.lineCount,
    );
    expect(verbosePhoto.imageBox.height).toBeLessThan(
      sparsePhoto.imageBox.height,
    );
    expect(verbosePhoto.imageBox.height).toBeGreaterThanOrEqual(
      PDF_PHOTO_FLOOR,
    );
  });

  it("continues a metadata block that cannot fit above the floor", () => {
    const longNote = Array.from(
      { length: 120 },
      (_, index) => `provenance-${index}`,
    ).join(" ");
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [filledWork({ notes: longNote })],
      sourceEnabled: everyFieldOn(),
      settings: settings(everyRowOn()),
    });

    expect(resolved.pages[0].kind).toBe("photo");
    expect(
      resolved.pages.slice(1).every((page) => page.kind === "metadata"),
    ).toBe(true);
    expect(resolved.pages.length).toBeGreaterThan(1);
    const photoPage = resolved.pages[0];
    expect(photoPage.kind).toBe("photo");
    if (photoPage.kind !== "photo") return;
    expect(photoPage.metadata.lineCount).toBe(
      Math.ceil(photoMetadataLineCapacity(resolved.geometry) / 2),
    );
    expect(photoPage.imageBox.height).toBeGreaterThanOrEqual(PDF_PHOTO_FLOOR);

    // Nothing is clipped: the drawn lines, read in order, hold the whole note.
    const drawn = resolved.pages.flatMap(pageLines).join(" ");
    expect(drawn).toContain("provenance-0 provenance-1");
    expect(drawn).toContain("provenance-118 provenance-119");
  });
});

describe("grid capacity from the resolved field set", () => {
  const works = (count: number, overrides: Partial<Artwork> = {}) =>
    Array.from({ length: count }, (_, index) =>
      artwork(`grid-${index}`, { artistName: `Artist ${index}`, ...overrides }),
    );

  const gridPages = (pages: PdfPageLayout[]) =>
    pages.filter((page) => page.kind === "grid");

  it("holds the design's six works for the default field set", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: works(12),
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(gridPages(resolved.pages).map((page) => page.cells.length)).toEqual([
      6, 6,
    ]);
  });

  it("holds fewer works when every field is enabled", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: works(12, {
        serie: "Serie",
        medium: "Oil",
        dimensions: "100 × 80 cm",
        editions: "3/5",
        acquisitionDate: "2021-04-02",
        acquisitionPrice: "1.200 €",
        placeOfOrigin: "Madrid",
        provenance: "Galería Sur",
        notes: "Signed",
        condition: "Good",
        currentValue: "2.400 €",
        availability: "available",
      }),
      sourceEnabled: everyFieldOn(),
      settings: settings(everyRowOn()),
    });

    const counts = gridPages(resolved.pages).map((page) => page.cells.length);
    expect(counts).toEqual([4, 4, 4]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(12);
  });

  it("falls to one work per page for a record that fills a page", () => {
    const longNote = Array.from(
      { length: 400 },
      (_, index) => `word-${index}`,
    ).join(" ");
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: works(3, { notes: longNote }),
      sourceEnabled: everyFieldOn(),
      settings: settings(everyRowOn()),
    });

    const pages = gridPages(resolved.pages);
    expect(pages.map((page) => page.cells.length)).toEqual([1, 1, 1]);
    expect(pages.every((page) => page.columns === 1)).toBe(true);
  });

  it("keeps the empty document's header-only page after the cover", () => {
    const resolved = resolvePdfDocument({
      kind: "catalogue",
      title: "Flores Solares",
      works: [],
      sourceEnabled: everyFieldOn(),
      settings: null,
    });

    expect(resolved.cover).not.toBeNull();
    expect(resolved.pages).toEqual([{ kind: "empty" }]);
  });
});
