import { describe, expect, it } from "vitest";

import type { Artwork, Catalogue, SelectionPublicRead } from "@arcula/shared";

import {
  publicArtworkMeta,
  publicCatalogueMeta,
  publicSelectionArtworkMeta,
  publicSelectionMeta,
} from "@/metadata/publicMeta";
import type {
  PublicArtworkData,
  PublicCatalogueData,
} from "@/components/catalogue/usePublicCatalogue";
import type {
  PublicSelectionArtworkData,
  PublicSelectionData,
} from "@/components/catalogue/usePublicSelection";

const CATALOGUE_ID = "AAAAAAAAAAAAAAAAAAAA";
const ARTWORK_ID = "BBBBBBBBBBBBBBBBBBBB";
const SELECTION_ID = "SSSSSSSSSSSSSSSSSSSS";

const catalogue = (overrides: Partial<Catalogue> = {}): Catalogue => ({
  id: CATALOGUE_ID,
  name: "Flores Solares",
  userId: "owner-1",
  isPublic: true,
  ...overrides,
});

const artwork = (overrides: Partial<Artwork> = {}): Artwork => ({
  id: ARTWORK_ID,
  userId: "owner-1",
  catalogueId: CATALOGUE_ID,
  title: "Estudio en rojo",
  artistName: "María López",
  status: "published",
  photos: [],
  documents: [],
  ...overrides,
});

const selection = (
  overrides: Partial<SelectionPublicRead> = {},
): SelectionPublicRead => ({
  selection: {
    id: SELECTION_ID,
    name: "Winter shortlist",
    description: "Twelve works for the fair.",
    isPublic: true,
  },
  catalogueName: "Flores Solares",
  kind: "collection",
  ...overrides,
});

const catalogueReady = (value: PublicCatalogueData) =>
  ({ status: "ready", value }) as const;

const artworkReady = (value: PublicArtworkData) =>
  ({ status: "ready", value }) as const;

const selectionReady = (value: PublicSelectionData) =>
  ({ status: "ready", value }) as const;

const selectionArtworkReady = (value: PublicSelectionArtworkData) =>
  ({ status: "ready", value }) as const;

const brandOnlyStatuses = [
  "loading",
  "private",
  "notFound",
  "error",
  "invalid",
] as const;

describe("publicCatalogueMeta", () => {
  it("names a ready Catalogue and carries its own description and website URL", () => {
    const meta = publicCatalogueMeta(
      catalogueReady({
        catalogue: catalogue({ description: "A handful of sunscapes." }),
        artworks: [],
      }),
    );

    expect(meta).toEqual({
      title: "Flores Solares — Árcula",
      description: "A handful of sunscapes.",
      og: {
        type: "website",
        path: `/catalogue/flores-solares-${CATALOGUE_ID}`,
      },
    });
  });

  it("collapses whitespace in the description", () => {
    const meta = publicCatalogueMeta(
      catalogueReady({
        catalogue: catalogue({ description: "  A handful\nof sunscapes.  " }),
        artworks: [],
      }),
    );

    expect(meta.description).toBe("A handful of sunscapes.");
  });

  it("omits a blank description, keeping the title and the other three tags", () => {
    const meta = publicCatalogueMeta(
      catalogueReady({
        catalogue: catalogue({ description: " \n\t " }),
        artworks: [],
      }),
    );

    expect(meta.title).toBe("Flores Solares — Árcula");
    expect(meta.description).toBeUndefined();
    expect(meta.og).toEqual({
      type: "website",
      path: `/catalogue/flores-solares-${CATALOGUE_ID}`,
    });
  });

  it("names a locked Catalogue", () => {
    expect(
      publicCatalogueMeta({
        status: "locked",
        catalogueName: "Flores Solares",
      }),
    ).toEqual({ title: "Flores Solares — Árcula" });
  });

  it("renders the brand for a lock with no name", () => {
    expect(publicCatalogueMeta({ status: "locked" })).toEqual({ title: null });
  });

  it.each(brandOnlyStatuses)("renders the brand for %s", (status) => {
    expect(publicCatalogueMeta({ status })).toEqual({ title: null });
  });
});

describe("publicArtworkMeta", () => {
  it("names the Artwork and its Catalogue, with an article URL", () => {
    const meta = publicArtworkMeta(
      artworkReady({ catalogue: catalogue(), artwork: artwork() }),
    );

    expect(meta).toEqual({
      title: "Estudio en rojo — Flores Solares — Árcula",
      description:
        "Estudio en rojo by María López — from the catalogue Flores Solares.",
      og: {
        type: "article",
        path: `/catalogue/flores-solares-${CATALOGUE_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
      },
    });
  });

  it("never derives the description from the visitor-private fields", () => {
    const meta = publicArtworkMeta(
      artworkReady({
        catalogue: catalogue(),
        artwork: artwork({
          notes: "Owner's private note",
          provenance: "A private chain of hands",
          condition: "A private condition report",
          acquisitionPrice: "4200",
          currentValue: "9000",
        }),
      }),
    );

    expect(meta.description).toBe(
      "Estudio en rojo by María López — from the catalogue Flores Solares.",
    );
  });

  it("names the Catalogue rather than the Artwork when the gate is locked", () => {
    // The work has not been disclosed behind the lock; the lock screen names
    // the Catalogue, so the tab does too.
    expect(
      publicArtworkMeta({ status: "locked", catalogueName: "Flores Solares" }),
    ).toEqual({ title: "Flores Solares — Árcula" });
  });

  it.each(brandOnlyStatuses)("renders the brand for %s", (status) => {
    expect(publicArtworkMeta({ status })).toEqual({ title: null });
  });
});

describe("publicSelectionMeta", () => {
  it("names the Selection and its Catalogue, with its own description", () => {
    const meta = publicSelectionMeta(
      selectionReady({ selection: selection(), artworks: [] }),
    );

    expect(meta).toEqual({
      title: "Winter shortlist — Flores Solares — Árcula",
      description: "Twelve works for the fair.",
      og: {
        type: "website",
        path: `/selection/winter-shortlist-${SELECTION_ID}`,
      },
    });
  });

  it("omits a blank description rather than publishing an empty tag", () => {
    const meta = publicSelectionMeta(
      selectionReady({
        selection: selection({
          selection: {
            id: SELECTION_ID,
            name: "Winter shortlist",
            isPublic: true,
          },
        }),
        artworks: [],
      }),
    );

    expect(meta.title).toBe("Winter shortlist — Flores Solares — Árcula");
    expect(meta.description).toBeUndefined();
    expect(meta.og?.path).toBe(`/selection/winter-shortlist-${SELECTION_ID}`);
  });

  it("names a locked Selection", () => {
    expect(
      publicSelectionMeta({
        status: "locked",
        selectionName: "Winter shortlist",
      }),
    ).toEqual({ title: "Winter shortlist — Árcula" });
  });

  it.each(brandOnlyStatuses)("renders the brand for %s", (status) => {
    expect(publicSelectionMeta({ status })).toEqual({ title: null });
  });
});

describe("publicSelectionArtworkMeta", () => {
  it("names the work, its Selection, and the Selection's own URL", () => {
    const meta = publicSelectionArtworkMeta(
      selectionArtworkReady({ selection: selection(), artwork: artwork() }),
    );

    expect(meta).toEqual({
      title: "Estudio en rojo — Winter shortlist — Árcula",
      description:
        "Estudio en rojo by María López — from the selection Winter shortlist.",
      og: {
        type: "article",
        path: `/selection/winter-shortlist-${SELECTION_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
      },
    });
  });

  it("names the Selection when the Selection's gate is locked", () => {
    expect(
      publicSelectionArtworkMeta({
        status: "locked",
        selectionName: "Winter shortlist",
      }),
    ).toEqual({ title: "Winter shortlist — Árcula" });
  });

  it.each(brandOnlyStatuses)("renders the brand for %s", (status) => {
    expect(publicSelectionArtworkMeta({ status })).toEqual({ title: null });
  });
});
