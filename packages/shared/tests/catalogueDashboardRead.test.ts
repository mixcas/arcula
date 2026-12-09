// The dashboard list is a distinct read contract: the base catalogue document
// plus a live Artwork count every row must carry. The public list and the
// single read stay the base document, so the dashboard schema is the one place
// that requires the count — a missing field is a parse failure at the service
// boundary, never a zero the card invents.
import { describe, expect, it } from "vitest";
import { catalogueDashboardReadSchema, catalogueReadSchema } from "../src";

const row = {
  id: "cccccccccccccccccccc",
  name: "Flores Solares",
  kind: "collection",
  userId: "uuuuuuuuuuuuuuuuuuuu",
  isPublic: true,
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 2, nanoseconds: 0 },
};

describe("catalogueDashboardReadSchema", () => {
  it("requires the live artwork count the dashboard cards render", () => {
    // The base document is still valid without a count: that is the public
    // list and the single read.
    expect(catalogueReadSchema.safeParse(row).success).toBe(true);

    expect(catalogueDashboardReadSchema.safeParse(row).success).toBe(false);

    const parsed = catalogueDashboardReadSchema.parse({
      ...row,
      artworkCount: 0,
      coverUrls: [],
    });
    expect(parsed.artworkCount).toBe(0);
  });

  it("requires the ordered cover array, empty included, and retires the single field", () => {
    // A dashboard row without the array is a parse failure, even when it still
    // carries the retired single cover: the array is the one contract.
    expect(
      catalogueDashboardReadSchema.safeParse({
        ...row,
        artworkCount: 0,
        coverUrl: "/api/v1/media?key=retired_medium.webp",
      }).success,
    ).toBe(false);

    const empty = catalogueDashboardReadSchema.parse({
      ...row,
      artworkCount: 0,
      coverUrls: [],
    });
    expect(empty.coverUrls).toEqual([]);

    const covers = [
      "/api/v1/media?key=artworks%2Fns%2Fcat%2Fart%2Fphotos%2Ffirst_square_sm.webp",
      "/api/v1/media?key=artworks%2Fns%2Fcat%2Fart%2Fphotos%2Fsecond_square_sm.webp",
    ];
    const parsed = catalogueDashboardReadSchema.parse({
      ...row,
      artworkCount: 2,
      coverUrls: covers,
      // The retired key rode along: it must not survive the parse.
      coverUrl: "/api/v1/media?key=retired_medium.webp",
    });
    // The order is the server's and the schema passes it through untouched.
    expect(parsed.coverUrls).toEqual(covers);
    expect(parsed).not.toHaveProperty("coverUrl");
  });

  it("rejects more than four covers, the card's ceiling", () => {
    const five = Array.from(
      { length: 5 },
      (_, index) => `/api/v1/media?key=cover-${String(index)}.webp`,
    );
    expect(
      catalogueDashboardReadSchema.safeParse({
        ...row,
        artworkCount: 5,
        coverUrls: five,
      }).success,
    ).toBe(false);
  });
});
