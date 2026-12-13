import { describe, expect, it } from "vitest";

import {
  cataloguePdfFileName,
  fitInsideBox,
  IMAGE_UNAVAILABLE,
  PRINT_BOX_PX,
  printedArtworkFields,
  printedSize,
  pdfTexts,
  selectionPdfFileName,
  shouldWarnForLargeExport,
} from "@/components/pdf/cataloguePdfPreflight";
import {
  buildCataloguePdfPlan,
  type CataloguePdfPage,
} from "@/components/pdf/cataloguePdfPlan";
import { resolvePdfDocument } from "@/components/pdf/pdfDocumentResolver";
import {
  ARTWORK_FIELD_KEYS,
  pdfFallbackCharacters,
  resolveArtworkFields,
  resolvePdfFields,
  type Artwork,
  type ArtworkFieldDeviations,
  type ArtworkFieldStates,
  type ArtworkPhoto,
  type Catalogue,
} from "@arcula/shared";

const photo = (id: string, name = `${id}.jpg`): ArtworkPhoto => ({
  id,
  order: 0,
  name,
  size: 100,
  contentType: "image/jpeg",
  width: 10,
  height: 10,
  original: { url: `/media/${id}`, size: 100, contentType: "image/jpeg" },
  variants: [],
});

const artwork = (overrides: Partial<Artwork> = {}): Artwork => ({
  id: "artwork-1",
  userId: "owner-1",
  catalogueId: "catalogue-1",
  title: "Untitled",
  artistName: "Unknown",
  photos: [],
  documents: [],
  ...overrides,
});

const catalogue = (overrides: Partial<Catalogue> = {}): Catalogue => ({
  id: "catalogue-1",
  name: "Flores Solares",
  kind: "collection",
  userId: "owner-1",
  isPublic: true,
  ...overrides,
});

/** Every togglable field on, for a test about layout rather than defaults. */
const everyFieldOn = (): ArtworkFieldDeviations =>
  Object.fromEntries(ARTWORK_FIELD_KEYS.map((field) => [field, true]));

/**
 * The rows a Catalogue's shipped settings print: the registry's order, the
 * source's ceiling and the money default, from the same functions the resolver
 * calls.
 */
const printedFieldsOf = (source: Catalogue) =>
  printedArtworkFields(
    resolvePdfFields(
      resolveArtworkFields(source.kind, source.artworkFields).enabled,
      null,
    ),
  );

/** The printed set of a Catalogue that records every field. */
const printed = () =>
  printedFieldsOf(catalogue({ artworkFields: everyFieldOn() }));

/** The Catalogue's text set, from the same plan and page walk the document uses. */
const catalogueTexts = (
  title: string,
  works: Artwork[],
  fields = printed(),
): string[] => pdfTexts(title, buildCataloguePdfPlan(works), fields);

describe("PRINT_BOX_PX", () => {
  it("is the 504 x 580 pt box at 300 dpi: 2100 x 2417 px", () => {
    // The width is exact; the height rounds up from 2416.67. Both numbers are
    // a correctness floor rather than a preference: the conversion caps here,
    // and `xxlarge`'s 3000 px exists because 2417 is past `xlarge`'s 2400.
    expect(PRINT_BOX_PX).toEqual({ width: 2100, height: 2417 });
  });
});

describe("fitInsideBox", () => {
  it("never enlarges a source smaller than the box", () => {
    expect(
      fitInsideBox({ width: 100, height: 50 }, { width: 2100, height: 2417 }),
    ).toEqual({ width: 100, height: 50 });
  });

  it("preserves the aspect ratio when the source is wider than the box", () => {
    expect(
      fitInsideBox(
        { width: 3250, height: 2000 },
        { width: 2100, height: 2417 },
      ),
    ).toEqual({ width: 2100, height: 1292 });
  });

  it("preserves the aspect ratio when the source is taller than the box", () => {
    expect(
      fitInsideBox(
        { width: 2000, height: 4326 },
        { width: 2100, height: 2417 },
      ),
    ).toEqual({ width: 1117, height: 2417 });
  });

  it("targets the box itself for a source exactly twice its size", () => {
    expect(
      fitInsideBox(
        { width: PRINT_BOX_PX.width * 2, height: PRINT_BOX_PX.height * 2 },
        PRINT_BOX_PX,
      ),
    ).toEqual({ width: 2100, height: 2417 });
  });

  it("fits the largest variant into the whole box", () => {
    // `xxlarge` of a 3:4 upload: 2250 x 3000 px. The height binds, and the
    // result is the box's height — which is what makes the largest photo page
    // fill its box rather than stopping 3 pt short.
    expect(fitInsideBox({ width: 2250, height: 3000 }, PRINT_BOX_PX)).toEqual({
      width: 1813,
      height: 2417,
    });
  });

  it("rounds to at least one pixel on a very thin source", () => {
    expect(
      fitInsideBox({ width: 10000, height: 1 }, { width: 10, height: 10 }),
    ).toEqual({ width: 10, height: 1 });
  });

  it("rounds fractional dimensions", () => {
    expect(
      fitInsideBox(
        { width: 1000, height: 4000 },
        { width: 2100, height: 2417 },
      ),
    ).toEqual({ width: 604, height: 2417 });
  });
});

describe("printedSize", () => {
  it("converts pixels to points at 300 dpi", () => {
    // 2100 px / 300 dpi = 7 in = 504 pt.
    expect(printedSize({ width: 2100, height: 1000 })).toEqual({
      width: 504,
      height: 240,
    });
  });

  it("keeps the converted photo's own pixel size, which may exceed the box", () => {
    // 2417 px at 300 dpi is 580.08 pt; the box is the cap, not the source.
    expect(printedSize(PRINT_BOX_PX).height).toBeCloseTo(580.08, 3);
  });
});

describe("the Catalogue's text set", () => {
  it("collects the catalogue name, titles, metadata values and placeholder", () => {
    const texts = catalogueTexts(
      "Flores Solares",
      [
        artwork({
          title: "Estudio en rojo",
          artistName: "María López",
          serie: "Rojo",
          medium: "Oil",
          dimensions: "100 × 80 cm",
          editions: "3/5",
          dateOfCreation: "2024",
          placeOfOrigin: "Madrid",
          photos: [photo("one", "IMG_1234.webp")],
        }),
      ],
      printed(),
    );

    expect(texts).toEqual([
      "Flores Solares",
      "Estudio en rojo",
      "María López",
      "Rojo",
      "2024",
      "Oil",
      "100 × 80 cm",
      "3/5",
      "Madrid",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("excludes the photo filename", () => {
    const texts = catalogueTexts(
      "Flores Solares",
      [artwork({ photos: [photo("one", "IMG_1234.webp")] })],
      printed(),
    );

    expect(texts).not.toContain("IMG_1234.webp");
    expect(texts.join(" ")).not.toContain("IMG_1234");
  });

  it("omits absent and blank metadata values", () => {
    const texts = catalogueTexts(
      "C",
      [
        artwork({
          title: "Sparse",
          artistName: "Ana",
          serie: "   ",
          medium: "",
        }),
      ],
      printed(),
    );

    expect(texts).toEqual(["C", "Sparse", "Ana", IMAGE_UNAVAILABLE]);
  });

  it("excludes drafts and deleted works", () => {
    const texts = catalogueTexts(
      "C",
      [
        artwork({
          id: "draft",
          title: "Secret draft",
          artistName: "Draft Artist",
          status: "draft",
        }),
        artwork({
          id: "deleted",
          title: "Deleted work",
          artistName: "Deleted Artist",
          deletedAt: { seconds: 1, nanoseconds: 0 },
        }),
      ],
      printed(),
    );

    expect(texts).toEqual(["C", IMAGE_UNAVAILABLE]);
  });

  it("keeps document order: the grid run before the photo page that follows", () => {
    const texts = catalogueTexts(
      "C",
      [
        // Sorts first by artist, and its grid page prints first: a photo work
        // only flushes the grid run before it, it does not jump ahead of it.
        artwork({ id: "grid", title: "Alpha", artistName: "Ana" }),
        artwork({
          id: "photo",
          title: "Zulu",
          artistName: "Zoe",
          photos: [photo("one")],
        }),
      ],
      printed(),
    );

    expect(texts).toEqual([
      "C",
      "Alpha",
      "Ana",
      "Zulu",
      "Zoe",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("dedupes repeated values", () => {
    const texts = catalogueTexts(
      "C",
      [
        artwork({ id: "a", title: "One", artistName: "Same Artist" }),
        artwork({ id: "b", title: "Two", artistName: "Same Artist" }),
      ],
      printed(),
    );

    expect(texts.filter((text) => text === "Same Artist")).toHaveLength(1);
  });

  it("feeds a non-ASCII title and catalogue name to the fallback set", () => {
    const texts = catalogueTexts(
      "收藏",
      [artwork({ title: "Été 日本", artistName: "Ana" })],
      printed(),
    );

    expect(pdfFallbackCharacters(texts)).toBe("Éé收日本藏");
  });

  it("does not feed a non-ASCII photo filename to the fallback set", () => {
    const texts = catalogueTexts(
      "C",
      [
        artwork({
          title: "Plain",
          artistName: "Ana",
          photos: [photo("one", "写真.jpg")],
        }),
      ],
      printed(),
    );

    expect(pdfFallbackCharacters(texts)).not.toContain("写");
  });
});

describe("pdfTexts", () => {
  it("collects the document's own title and the works its pages print", () => {
    const works = [
      artwork({
        id: "photo",
        title: "Zulu",
        artistName: "Zoe",
        photos: [photo("one")],
      }),
      artwork({ id: "grid", title: "Alpha", artistName: "Ana" }),
    ];
    const pages = buildCataloguePdfPlan(works);

    expect(pdfTexts("Flores Solares", pages, printed())).toEqual([
      "Flores Solares",
      "Alpha",
      "Ana",
      "Zulu",
      "Zoe",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("reads the pages it is given, not a Catalogue's plan", () => {
    // A Selection's plan keeps Drafts and never sorts; feeding the document's
    // own pages is what keeps the fallback font's set and the printed title in
    // agreement with the renderer.
    const pages: CataloguePdfPage[] = [
      {
        kind: "grid",
        artworks: [artwork({ id: "draft", title: "Draft", status: "draft" })],
      },
    ];

    const texts = pdfTexts("Winter shortlist", pages, printed());

    expect(texts).toEqual([
      "Winter shortlist",
      "Draft",
      "Unknown",
      IMAGE_UNAVAILABLE,
    ]);
  });
});

/** Every togglable field off: a Catalogue that records only the fixed two. */
const everyFieldOff = (): ArtworkFieldDeviations =>
  Object.fromEntries(ARTWORK_FIELD_KEYS.map((field) => [field, false]));

describe("the fields the Catalogue records", () => {
  it("prints every registry field in registry order, Title and Artist leading", () => {
    const enabled: ArtworkFieldStates = {
      ...resolveArtworkFields("collection", everyFieldOn()).enabled,
      medium: false,
      editions: false,
    };

    expect(printedArtworkFields(enabled)).toEqual({
      rows: [
        "title",
        "artistName",
        "serie",
        "dateOfCreation",
        "dimensions",
        "acquisitionDate",
        "acquisitionPrice",
        "placeOfOrigin",
        "provenance",
        "notes",
        "condition",
        "currentValue",
        "availability",
      ],
    });
  });

  it("makes all thirteen registry fields printable", () => {
    const fields = printedArtworkFields(
      resolveArtworkFields("collection", everyFieldOn()).enabled,
    );

    expect(fields.rows).toEqual(["title", "artistName", ...ARTWORK_FIELD_KEYS]);
  });

  it("drops a disabled field's row and keeps the registry's order", () => {
    const fields = printedFieldsOf(
      catalogue({
        artworkFields: {
          ...everyFieldOn(),
          medium: false,
          editions: false,
        },
      }),
    );

    expect(fields).toEqual({
      rows: [
        "title",
        "artistName",
        "serie",
        "dateOfCreation",
        "dimensions",
        "acquisitionDate",
        "placeOfOrigin",
        "provenance",
        "notes",
        "condition",
        "availability",
      ],
    });

    const texts = catalogueTexts(
      "C",
      [
        artwork({
          title: "Title",
          artistName: "Artist",
          serie: "Serie",
          medium: "Oil",
          dimensions: "100 × 80 cm",
          editions: "3/5",
          dateOfCreation: "2024",
          placeOfOrigin: "Madrid",
        }),
      ],
      fields,
    );

    // The disabled fields' values are absent; the registry's order is untouched.
    expect(texts).toEqual([
      "C",
      "Title",
      "Artist",
      "Serie",
      "2024",
      "100 × 80 cm",
      "Madrid",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("always prints Title and Artist name, even with every togglable field off", () => {
    const fields = printedFieldsOf(
      catalogue({ artworkFields: everyFieldOff() }),
    );

    expect(fields).toEqual({ rows: ["title", "artistName"] });

    const texts = catalogueTexts(
      "C",
      [
        artwork({
          title: "Still Named",
          artistName: "Still Credited",
          serie: "Hidden",
          notes: "Hidden too",
        }),
      ],
      fields,
    );

    expect(texts).toEqual([
      "C",
      "Still Named",
      "Still Credited",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("feeds a non-ASCII value in a newly printable field to the fallback set", () => {
    const fields = printedFieldsOf(
      catalogue({
        artworkFields: { provenance: true, notes: true },
      }),
    );

    const texts = catalogueTexts(
      "C",
      [
        artwork({
          title: "Plain",
          artistName: "Ana",
          provenance: "Colección 日本",
          notes: "Bordado señorial",
        }),
      ],
      fields,
    );

    expect(pdfFallbackCharacters(texts)).toContain("日");
    expect(pdfFallbackCharacters(texts)).toContain("ñ");
  });

  it("keeps the photo pages when a field is disabled", () => {
    const fields = printedFieldsOf(
      catalogue({ artworkFields: { medium: false } }),
    );

    const texts = catalogueTexts(
      "C",
      [
        artwork({
          id: "grid",
          title: "Alpha",
          artistName: "Ana",
          medium: "Oil",
        }),
        artwork({
          id: "photo",
          title: "Zulu",
          artistName: "Zoe",
          medium: "Oil",
          photos: [photo("one")],
        }),
      ],
      fields,
    );

    // The works keep their sorted reading order; only the disabled line is gone.
    expect(texts).toEqual([
      "C",
      "Alpha",
      "Ana",
      "Zulu",
      "Zoe",
      IMAGE_UNAVAILABLE,
    ]);
  });

  it("filters a visitor's PDF exactly as a member's, from the public read", () => {
    const works = [
      artwork({
        title: "Title",
        artistName: "Artist",
        serie: "Serie",
        medium: "Oil",
      }),
    ];
    // A member's read adds the role and the password bit; the public read is
    // the same document without them. The printed set reads neither.
    const member = catalogue({
      artworkFields: { medium: false },
      role: "owner",
      isPasswordProtected: false,
    });
    const visitor = catalogue({ artworkFields: { medium: false } });

    expect(printedFieldsOf(visitor)).toEqual(printedFieldsOf(member));
    expect(
      catalogueTexts(visitor.name, works, printedFieldsOf(visitor)),
    ).toEqual(catalogueTexts(member.name, works, printedFieldsOf(member)));
    expect(
      catalogueTexts(visitor.name, works, printedFieldsOf(visitor)),
    ).not.toContain("Oil");
  });

  it("resolves a Selection's public read to the source Catalogue's printed set", () => {
    // The public Selection read carries the same Kind and deviations a
    // Catalogue's does, so both exports pass the same facts to the resolver.
    const source = catalogue({
      kind: "portfolio",
      artworkFields: { medium: false, editions: false },
    });
    const sourceEnabled = resolveArtworkFields(
      source.kind,
      source.artworkFields,
    ).enabled;

    const cataloguePdf = resolvePdfDocument({
      kind: "catalogue",
      title: source.name,
      works: [],
      sourceEnabled,
      settings: null,
    });
    const selectionPdf = resolvePdfDocument({
      kind: "selection",
      title: "Winter shortlist",
      works: [],
      sourceEnabled,
      settings: null,
    });

    expect(selectionPdf.fields).toEqual(cataloguePdf.fields);
  });
});

describe("shouldWarnForLargeExport", () => {
  it.each([
    [30, undefined, false, true],
    [29, undefined, false, false],
    [15, 4, false, true],
    [15, 3, false, true],
    [15, undefined, true, true],
    [15, 8, true, true],
    [15, 8, false, false],
    [14, 4, true, false],
    [0, 1, true, false],
    [99, undefined, false, true],
  ])(
    "warns for %i photo pages with memory %s and mobile %s as %s",
    (photoPages, deviceMemory, isMobileLayout, expected) => {
      expect(
        shouldWarnForLargeExport(photoPages, deviceMemory, isMobileLayout),
      ).toBe(expected);
    },
  );
});

describe("cataloguePdfFileName", () => {
  it("urlizes the catalogue name", () => {
    expect(cataloguePdfFileName("Flores Solares")).toBe("flores-solares.pdf");
  });

  it("collapses punctuation and spacing", () => {
    expect(cataloguePdfFileName("  ¡Hola!  Arte ")).toBe("hola-arte.pdf");
  });

  it("keeps accented letters without their accents", () => {
    expect(cataloguePdfFileName("Colección Árcula")).toBe(
      "coleccion-arcula.pdf",
    );
  });

  it("falls back to catalogue for a fully non-ASCII name", () => {
    expect(cataloguePdfFileName("收藏")).toBe("catalogue.pdf");
  });

  it("falls back to catalogue for a name with nothing urlizable", () => {
    expect(cataloguePdfFileName("!!!")).toBe("catalogue.pdf");
  });

  it("falls back to catalogue for an empty name", () => {
    expect(cataloguePdfFileName("")).toBe("catalogue.pdf");
  });
});

describe("selectionPdfFileName", () => {
  it("urlizes the Selection's name", () => {
    expect(selectionPdfFileName("Winter Shortlist")).toBe(
      "winter-shortlist.pdf",
    );
  });

  it("falls back to selection, never to catalogue", () => {
    expect(selectionPdfFileName("收藏")).toBe("selection.pdf");
    expect(selectionPdfFileName("!!!")).toBe("selection.pdf");
    expect(selectionPdfFileName("")).toBe("selection.pdf");
  });
});
