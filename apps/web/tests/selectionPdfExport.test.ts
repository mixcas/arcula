import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  Artwork,
  ArtworkPhoto,
  Catalogue,
  SelectionPublicRead,
} from "@arcula/shared";
import { resolvePdfSettings } from "@arcula/shared";

/**
 * One document component, two exports.
 *
 * The renderer is mocked because nothing here is about React-PDF's layout: the
 * assertion is the element both adapters hand it, which is what keeps a
 * Selection from growing a second renderer.
 */

const { pdfMock } = vi.hoisted(() => ({
  pdfMock: vi.fn(),
}));

vi.mock("@react-pdf/renderer", () => {
  const stub = () => null;
  return {
    Document: stub,
    Image: stub,
    Page: stub,
    Text: stub,
    View: stub,
    StyleSheet: { create: (styles: unknown) => styles },
    Font: {
      register: vi.fn(),
      registerHyphenationCallback: vi.fn(),
    },
    pdf: pdfMock,
  };
});

import { CataloguePdf } from "@/components/pdf/cataloguePdfDocument";
import { exportCatalogue } from "@/components/pdf/exportCatalogue";
import { exportSelection } from "@/components/pdf/selectionPdfExport";
import type { PdfPageLayout } from "@/components/pdf/pdfPageLayout";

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

const selectionRead = (
  overrides: Partial<SelectionPublicRead> = {},
): SelectionPublicRead => ({
  selection: {
    id: "SSSSSSSSSSSSSSSSSSSS",
    name: "Winter shortlist",
    isPublic: true,
  },
  catalogueName: "Flores Solares",
  kind: "collection",
  ...overrides,
});

const catalogue: Catalogue = {
  id: "CCCCCCCCCCCCCCCCCCCC",
  name: "Flores Solares",
  kind: "collection",
  userId: "owner-1",
  isPublic: true,
};

const firstDocument = (): ReactElement<{
  title: string;
  catalogueName?: string;
  pageSize: string;
  crop: string;
  cover?: {
    name: string;
    description?: string;
    catalogueName?: string;
  } | null;
  pages: PdfPageLayout[];
}> =>
  pdfMock.mock.calls[0][0] as ReactElement<{
    title: string;
    catalogueName?: string;
    pageSize: string;
    crop: string;
    cover?: {
      name: string;
      description?: string;
      catalogueName?: string;
    } | null;
    pages: PdfPageLayout[];
  }>;

/** Every metadata line the document's pages draw, in reading order. */
const drawnLines = (document: ReactElement<{ pages: PdfPageLayout[] }>) =>
  document.props.pages.flatMap((page) => {
    if (page.kind === "photo" || page.kind === "metadata") {
      return page.metadata.columns.flat().map((line) => line.text);
    }
    if (page.kind === "grid") {
      return page.cells.flatMap((cell) => cell.lines.map((line) => line.text));
    }
    return [];
  });

const photo = (id: string): ArtworkPhoto => ({
  id,
  order: 0,
  name: `${id}.jpg`,
  size: 100,
  contentType: "image/jpeg",
  width: 10,
  height: 10,
  original: { url: `/media/${id}`, size: 100, contentType: "image/jpeg" },
  variants: [
    {
      key: "xxlarge",
      url: `/media/${id}/xxlarge?selection=SSSSSSSSSSSSSSSSSSSS`,
      width: 10,
      height: 10,
      size: 100,
      contentType: "image/jpeg",
    },
  ],
});

afterEach(() => {
  pdfMock.mockReset();
  vi.unstubAllGlobals();
});

describe("the shared export run", () => {
  it("renders a Selection through the Catalogue's document component", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const works = [
      artwork("draft", { status: "draft" }),
      artwork("published", { status: "published" }),
    ];

    const result = await exportSelection(selectionRead(), works);

    expect(result.pages).toBe(1);
    const document = firstDocument();
    expect(document.type).toBe(CataloguePdf);
    expect(document.props.title).toBe("Winter shortlist");
    expect(document.props.pageSize).toBe("letter");
    expect(document.props.pages.map((page) => page.kind)).toEqual(["grid"]);
    const page = document.props.pages[0];
    expect(page.kind).toBe("grid");
    if (page.kind !== "grid") return;
    expect(page.cells.map((cell) => cell.artwork.id)).toEqual([
      "draft",
      "published",
    ]);
  });

  it("keeps the Catalogue export on the same component and its own title", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));

    await exportCatalogue(catalogue, [artwork("published")]);

    const document = firstDocument();
    expect(document.type).toBe(CataloguePdf);
    expect(document.props.title).toBe("Flores Solares");
  });

  it("prints the Selection's own name and description on its cover", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const read = selectionRead();
    read.selection.description = "Six works for the winter salon.";

    await exportSelection(read, [artwork("one")]);

    expect(firstDocument().props.cover).toEqual({
      name: "Winter shortlist",
      description: "Six works for the winter salon.",
    });
  });

  it("credits the source Catalogue's name when the Selection asks for it", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const read = selectionRead();
    read.selection.pdfSettings = {
      ...resolvePdfSettings("selection", null),
      includeCatalogueName: true,
    };

    await exportSelection(read, [artwork("one")]);

    const document = firstDocument();
    expect(document.props.catalogueName).toBe("Flores Solares");
    expect(document.props.cover).toEqual({
      name: "Winter shortlist",
      catalogueName: "Flores Solares",
    });
  });

  it("prints a Selection with the source Catalogue's field choices", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const read = selectionRead({
      kind: "portfolio",
      artworkFields: {
        medium: false,
        editions: false,
        serie: true,
        placeOfOrigin: true,
      },
    });

    await exportSelection(read, [
      artwork("one", {
        serie: "Rojo",
        medium: "Oil",
        editions: "3/5",
        placeOfOrigin: "Madrid",
      }),
    ]);

    const document = firstDocument();
    const lines = drawnLines(document);
    // The source Catalogue's choices: Serie and Place of origin on, Medium and
    // Editions off.
    expect(lines).toEqual(expect.arrayContaining(["Rojo", "Madrid"]));
    expect(lines).not.toContain("Oil");
    expect(lines).not.toContain("3/5");
    expect(document.props.pages.length).toBeGreaterThan(0);
  });

  it("prints only what the Catalogue PDF settings leave enabled", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));

    await exportCatalogue(
      {
        ...catalogue,
        artworkFields: { medium: true, serie: true },
        pdfSettings: {
          ...resolvePdfSettings("catalogue", null),
          fields: { medium: false },
        },
      },
      [artwork("one", { serie: "Rojo", medium: "Oil" })],
    );

    const lines = drawnLines(firstDocument());
    expect(lines).toContain("Rojo");
    expect(lines).not.toContain("Oil");
  });

  it("prints the saved page size and crop through the shared document", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));

    await exportCatalogue(
      {
        ...catalogue,
        pdfSettings: {
          ...resolvePdfSettings("catalogue", null),
          pageSize: "a4",
          crop: "cover",
        },
      },
      [artwork("one")],
    );

    const document = firstDocument();
    expect(document.props.pageSize).toBe("a4");
    expect(document.props.crop).toBe("cover");
  });

  it("prints the Catalogue's works in the saved sort order", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));

    await exportCatalogue(
      {
        ...catalogue,
        pdfSettings: {
          ...resolvePdfSettings("catalogue", null),
          sort: "date-asc",
        },
      },
      [
        artwork("new", { artistName: "Bea", dateOfCreation: "1992" }),
        artwork("old", { artistName: "Ana", dateOfCreation: "1889" }),
      ],
    );

    const pages = firstDocument().props.pages as {
      artworks?: Artwork[];
    }[];
    expect(
      pages.flatMap((page) => page.artworks?.map((work) => work.id) ?? []),
    ).toEqual(["old", "new"]);
  });

  it("prints only what the Selection PDF settings leave enabled", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const read = selectionRead({
      kind: "portfolio",
      artworkFields: { medium: true, serie: true },
    });

    await exportSelection(
      {
        ...read,
        selection: {
          ...read.selection,
          pdfSettings: {
            ...resolvePdfSettings("selection", null),
            fields: { serie: false },
          },
        },
      },
      [artwork("one", { serie: "Rojo", medium: "Oil" })],
    );

    const lines = drawnLines(firstDocument());
    expect(lines).toContain("Oil");
    expect(lines).not.toContain("Rojo");
  });

  it("fetches a photo at the works read's URL verbatim, scope intact", async () => {
    pdfMock.mockImplementation(() => ({
      toBlob: () => Promise.resolve(new Blob(["pdf"])),
    }));
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(new Response(null, { status: 200 })),
    );
    vi.stubGlobal("fetch", fetchMock);

    // The photo's decode fails in this environment; a failed photo is a
    // placeholder, which is exactly what makes the fetch itself observable.
    await exportSelection(selectionRead(), [
      artwork("with-photo", { photos: [photo("p1")] }),
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      "/media/p1/xxlarge?selection=SSSSSSSSSSSSSSSSSSSS",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });
});
