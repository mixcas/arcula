import { describe, expect, it } from "vitest";

import {
  buildCataloguePdfPlan,
  isExportableArtwork,
  photoPageCount,
  type CataloguePdfPage,
} from "@/components/pdf/cataloguePdfPlan";
import {
  PDF_CATALOGUE_SORTS,
  type Artwork,
  type ArtworkPhoto,
} from "@arcula/shared";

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

const photoPages = (plan: CataloguePdfPage[]) =>
  plan.filter((page) => page.kind === "photo");

const gridPages = (plan: CataloguePdfPage[]) =>
  plan.filter((page) => page.kind === "grid");

/** The works named by a plan, in reading order, without duplicates. */
const plannedArtworkIds = (plan: CataloguePdfPage[]): string[] => {
  const ids = plan.flatMap((page) => {
    if (page.kind === "photo") return [page.artwork.id];
    if (page.kind === "grid") return page.artworks.map((work) => work.id);
    return [];
  });
  return [...new Set(ids)];
};

describe("isExportableArtwork", () => {
  it("exports a published work", () => {
    expect(isExportableArtwork(artwork({ status: "published" }))).toBe(true);
  });

  it("excludes a draft", () => {
    expect(isExportableArtwork(artwork({ status: "draft" }))).toBe(false);
  });

  it("reads an absent status as published", () => {
    const work = artwork();
    delete work.status;
    expect(isExportableArtwork(work)).toBe(true);
  });

  it("excludes a soft-deleted work", () => {
    expect(
      isExportableArtwork(
        artwork({ deletedAt: { seconds: 1, nanoseconds: 0 } }),
      ),
    ).toBe(false);
  });

  it("treats a null deletedAt as live", () => {
    expect(isExportableArtwork(artwork({ deletedAt: null }))).toBe(true);
  });
});

describe("buildCataloguePdfPlan ordering", () => {
  it("orders by artist name before title", () => {
    const plan = buildCataloguePdfPlan([
      artwork({ id: "b", artistName: "Beta", title: "Alpha" }),
      artwork({ id: "a", artistName: "Alpha", title: "Zulu" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["a", "b"]);
  });

  it("orders by title within one artist", () => {
    const plan = buildCataloguePdfPlan([
      artwork({ id: "beta", artistName: "Same", title: "Beta" }),
      artwork({ id: "alpha", artistName: "Same", title: "Alpha" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["alpha", "beta"]);
  });

  it("is case-insensitive", () => {
    const plan = buildCataloguePdfPlan([
      artwork({ id: "upper", artistName: "Beta" }),
      artwork({ id: "lower", artistName: "alpha" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["lower", "upper"]);
  });

  it("is accent-insensitive", () => {
    // Base sensitivity makes these two artists equal, so the id decides; the
    // default variant sensitivity would put the accented name last instead.
    const plan = buildCataloguePdfPlan([
      artwork({ id: "a", artistName: "Émile" }),
      artwork({ id: "b", artistName: "Emile" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["a", "b"]);
  });

  it("is numeric-aware", () => {
    const plan = buildCataloguePdfPlan([
      artwork({ id: "ten", artistName: "Same", title: "Plate 10" }),
      artwork({ id: "two", artistName: "Same", title: "Plate 2" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["two", "ten"]);
  });

  it("breaks an exact tie by raw id, not by the base collator", () => {
    // `p02` and `p2` are equal under the base/numeric collator, so a
    // collator-based tie-break would keep the input order; the raw id must
    // decide.
    const plan = buildCataloguePdfPlan([
      artwork({ id: "p2", artistName: "Same", title: "Same" }),
      artwork({ id: "p02", artistName: "Same", title: "Same" }),
      artwork({ id: "a", artistName: "Same", title: "Same" }),
      artwork({ id: "b", artistName: "Same", title: "Same" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual(["a", "b", "p02", "p2"]);
  });
});

describe("buildCataloguePdfPlan sort orders", () => {
  const works = [
    artwork({
      id: "undated",
      artistName: "Zoe",
      title: "Beta",
    }),
    artwork({
      id: "old",
      artistName: "Ana",
      title: "Zulu",
      dateOfCreation: "circa 1889",
    }),
    artwork({
      id: "new",
      artistName: "Bea",
      title: "Alpha",
      dateOfCreation: "1992",
    }),
    artwork({
      id: "middle",
      artistName: "Cara",
      title: "Mike",
      dateOfCreation: "1950",
    }),
    artwork({
      id: "draft",
      artistName: "Ada",
      title: "Draft",
      dateOfCreation: "2000",
      status: "draft",
    }),
    artwork({
      id: "deleted",
      artistName: "Ada",
      title: "Gone",
      dateOfCreation: "2001",
      deletedAt: { seconds: 1, nanoseconds: 0 },
    }),
  ];

  it("keeps artist then title as the default", () => {
    expect(plannedArtworkIds(buildCataloguePdfPlan(works))).toEqual([
      "old",
      "new",
      "middle",
      "undated",
    ]);
  });

  it("orders by title", () => {
    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "title" })),
    ).toEqual(["new", "undated", "middle", "old"]);
  });

  it("puts the newest dated work first for date-desc", () => {
    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "date-desc" })),
    ).toEqual(["new", "middle", "old", "undated"]);
  });

  it("puts the oldest dated work first for date-asc", () => {
    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "date-asc" })),
    ).toEqual(["old", "middle", "new", "undated"]);
  });

  it("reads the first four-digit year from free text and leaves undated last both ways", () => {
    const works = [
      artwork({ id: "circa", artistName: "A", dateOfCreation: "circa 1889" }),
      artwork({ id: "range", artistName: "B", dateOfCreation: "1888–1890" }),
      artwork({ id: "spring", artistName: "C", dateOfCreation: "Spring 1890" }),
      artwork({ id: "unknown", artistName: "D", dateOfCreation: "n.d." }),
      artwork({ id: "empty", artistName: "E", dateOfCreation: "" }),
    ];

    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "date-asc" })),
    ).toEqual(["range", "circa", "spring", "unknown", "empty"]);
    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "date-desc" })),
    ).toEqual(["spring", "circa", "range", "unknown", "empty"]);
  });

  it("breaks a date tie by artist, then title, then raw id", () => {
    const works = [
      artwork({
        id: "b",
        artistName: "Beta",
        title: "Same",
        dateOfCreation: "1900",
      }),
      artwork({
        id: "p2",
        artistName: "Alpha",
        title: "Zulu",
        dateOfCreation: "1900",
      }),
      artwork({
        id: "p02",
        artistName: "Alpha",
        title: "Zulu",
        dateOfCreation: "1900",
      }),
      artwork({
        id: "a",
        artistName: "Alpha",
        title: "Alpha",
        dateOfCreation: "1900",
      }),
    ];

    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "date-desc" })),
    ).toEqual(["a", "p02", "p2", "b"]);
  });

  it("breaks a title tie by artist, then raw id", () => {
    const works = [
      artwork({ id: "b", artistName: "Beta", title: "Same" }),
      artwork({ id: "z", artistName: "Alpha", title: "Same" }),
      artwork({ id: "a", artistName: "Alpha", title: "Same" }),
    ];

    expect(
      plannedArtworkIds(buildCataloguePdfPlan(works, { sort: "title" })),
    ).toEqual(["a", "z", "b"]);
  });

  it.each(PDF_CATALOGUE_SORTS)(
    "prints only published, live works under %s",
    (sort) => {
      const ids = plannedArtworkIds(buildCataloguePdfPlan(works, sort));

      expect(ids).not.toContain("draft");
      expect(ids).not.toContain("deleted");
      expect(ids).toHaveLength(4);
    },
  );

  it("does not reorder the works it was handed", () => {
    const storedOrder = works.map((work) => work.id);

    buildCataloguePdfPlan(works, { sort: "date-desc" });

    expect(works.map((work) => work.id)).toEqual(storedOrder);
  });
});

describe("buildCataloguePdfPlan photo pages", () => {
  it.each([
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 3],
  ])("turns %i photos into %i pages", (count, expectedPages) => {
    const photos = Array.from({ length: count }, (_, index) =>
      photo(`photo-${index}`, index),
    );
    const plan = buildCataloguePdfPlan([artwork({ photos })]);

    expect(photoPages(plan)).toHaveLength(expectedPages);
    expect(plan).toHaveLength(expectedPages);
  });

  it("uses the first three photos in stored order and never the fourth", () => {
    const plan = buildCataloguePdfPlan([
      artwork({
        id: "shuffled",
        photos: [
          photo("third", 2),
          photo("first", 0),
          photo("second", 1),
          photo("fourth", 3),
        ],
      }),
    ]);

    expect(
      photoPages(plan).map((page) =>
        page.kind === "photo" ? page.photo.id : null,
      ),
    ).toEqual(["first", "second", "third"]);
  });

  it("classifies a photo page by presence, not by a usable URL", () => {
    const unloadable = photo("missing", 0);
    unloadable.original = { url: "", size: 0, contentType: "" };
    unloadable.variants = [];

    const plan = buildCataloguePdfPlan([artwork({ photos: [unloadable] })]);

    expect(photoPages(plan)).toHaveLength(1);
    expect(gridPages(plan)).toHaveLength(0);
  });
});

describe("buildCataloguePdfPlan grid pages", () => {
  it("groups no-photo works six per page with a partial last page", () => {
    const works = Array.from({ length: 7 }, (_, index) =>
      artwork({
        id: `work-${index}`,
        artistName: `Artist ${index}`,
      }),
    );

    const plan = buildCataloguePdfPlan(works);
    const grids = gridPages(plan);

    expect(grids).toHaveLength(2);
    expect(
      grids.map((page) => (page.kind === "grid" ? page.artworks.length : 0)),
    ).toEqual([6, 1]);
  });

  it("keeps the sorted order inside and across grid pages", () => {
    const works = [
      artwork({ id: "g", artistName: "Artist 7" }),
      artwork({ id: "c", artistName: "Artist 3" }),
      artwork({ id: "a", artistName: "Artist 1" }),
      artwork({ id: "f", artistName: "Artist 6" }),
      artwork({ id: "b", artistName: "Artist 2" }),
      artwork({ id: "e", artistName: "Artist 5" }),
      artwork({ id: "d", artistName: "Artist 4" }),
    ];

    const ids = gridPages(buildCataloguePdfPlan(works)).flatMap((page) =>
      page.kind === "grid" ? page.artworks.map((work) => work.id) : [],
    );

    expect(ids).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  });

  it("prints a mixed photo and no-photo sorted list in reading order", () => {
    const plan = buildCataloguePdfPlan([
      artwork({
        id: "c-photo",
        artistName: "C",
        photos: [photo("c-one", 0)],
      }),
      artwork({ id: "a-photo", artistName: "A", photos: [photo("a-one", 0)] }),
      artwork({ id: "b-no-photo", artistName: "B" }),
    ]);

    expect(plannedArtworkIds(plan)).toEqual([
      "a-photo",
      "b-no-photo",
      "c-photo",
    ]);
  });

  it("never crosses a work between the photo pages and the grid", () => {
    const withPhotos = artwork({
      id: "photo-work",
      artistName: "A",
      photos: [photo("one", 0), photo("two", 1), photo("three", 2)],
    });
    const firstGrid = artwork({ id: "grid-a", artistName: "B" });
    const secondGrid = artwork({ id: "grid-b", artistName: "C" });

    const plan = buildCataloguePdfPlan([withPhotos, firstGrid, secondGrid]);

    expect(
      photoPages(plan).every(
        (page) => page.kind === "photo" && page.artwork.id === "photo-work",
      ),
    ).toBe(true);
    expect(
      gridPages(plan).flatMap((page) =>
        page.kind === "grid" ? page.artworks.map((work) => work.id) : [],
      ),
    ).toEqual(["grid-a", "grid-b"]);
  });
});

describe("buildCataloguePdfPlan page count", () => {
  it("is the photo pages plus the grid pages for a mixed catalogue", () => {
    const threePhotos = artwork({
      id: "three",
      artistName: "A",
      photos: [photo("a", 0), photo("b", 1), photo("c", 2)],
    });
    const onePhoto = artwork({
      id: "one",
      artistName: "B",
      photos: [photo("d", 0)],
    });
    const gridWorks = Array.from({ length: 7 }, (_, index) =>
      artwork({ id: `grid-${index}`, artistName: `Grid ${index}` }),
    );

    const plan = buildCataloguePdfPlan([threePhotos, onePhoto, ...gridWorks]);

    const photoCount = photoPages(plan).length;
    const gridCount = gridPages(plan).length;

    expect(photoCount).toBe(4);
    expect(gridCount).toBe(2);
    expect(photoPageCount(plan)).toBe(photoCount);
    expect(plan).toHaveLength(photoCount + gridCount);
    expect(plan).toHaveLength(6);
  });

  it("counts no photo pages in a grid-only or empty plan", () => {
    expect(photoPageCount(buildCataloguePdfPlan([artwork()]))).toBe(0);
    expect(photoPageCount(buildCataloguePdfPlan([]))).toBe(0);
  });

  it("is exactly one empty page for an empty catalogue", () => {
    expect(buildCataloguePdfPlan([])).toEqual([{ kind: "empty" }]);
  });

  it("is exactly one empty page when every work is a draft", () => {
    const plan = buildCataloguePdfPlan([
      artwork({ id: "draft-a", status: "draft" }),
      artwork({ id: "draft-b", status: "draft" }),
    ]);

    expect(plan).toEqual([{ kind: "empty" }]);
  });

  it("is exactly one empty page when the only works are deleted", () => {
    const plan = buildCataloguePdfPlan([
      artwork({
        id: "gone",
        deletedAt: { seconds: 1, nanoseconds: 0 },
      }),
    ]);

    expect(plan).toEqual([{ kind: "empty" }]);
  });
});
