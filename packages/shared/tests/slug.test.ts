import { describe, expect, it } from "vitest";
import { catalogueSlug, parseId, parseSlugName, urlizeName } from "../src/slug";

/**
 * The two halves of a route segment, from the one module that owns their
 * boundary. `parseId` recovers what the API looks up; `parseSlugName` recovers
 * the readable front a breadcrumb can show without guessing at the id.
 */
describe("parseSlugName", () => {
  it("keeps the urlized name and drops the id", () => {
    expect(parseSlugName("flores-solares-abc123")).toBe("flores-solares");
  });

  it("returns null for a bare id, so the caller supplies its own word", () => {
    expect(parseSlugName("abc123")).toBeNull();
    expect(parseSlugName("")).toBeNull();
  });

  it("splits on the last hyphen, as parseId does", () => {
    const id = "abc123";
    const param = catalogueSlug("Membrana's", id);

    expect(parseId(param)).toBe(id);
    expect(parseSlugName(param)).toBe(urlizeName("Membrana's"));
  });
});
