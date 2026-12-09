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
    });
    expect(parsed.artworkCount).toBe(0);
  });

  it("carries an optional cover URL and keeps it absent when there is none", () => {
    const coverUrl =
      "/api/v1/media?key=artworks%2Fns%2Fcat%2Fart%2Fphotos%2Fp_medium.webp";
    const parsed = catalogueDashboardReadSchema.parse({
      ...row,
      artworkCount: 1,
      coverUrl,
    });
    // A row with no live photo simply has no key; the card reads that as the
    // monogram fallback rather than a broken image.
    expect(parsed.coverUrl).toBe(coverUrl);
    expect(
      catalogueDashboardReadSchema.parse({ ...row, artworkCount: 0 }),
    ).not.toHaveProperty("coverUrl");
  });
});
