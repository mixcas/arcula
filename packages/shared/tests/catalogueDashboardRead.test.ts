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
});
