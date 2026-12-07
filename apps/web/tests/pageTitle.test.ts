import { describe, expect, it } from "vitest";

import { pageTitle } from "@/metadata/pageTitle";

/**
 * The title composer, as the page-metadata contract states it: a subject, at
 * most one parent, then the brand; an em dash between each; a blank segment is
 * dropped and all-blank answers null so the head can render the brand alone.
 */
describe("pageTitle", () => {
  it("names a document's own page with the brand", () => {
    expect(pageTitle("Flores Solares")).toBe("Flores Solares — Árcula");
  });

  it("puts a page's subject before its parent document", () => {
    expect(pageTitle("Catalogue settings", "Flores Solares")).toBe(
      "Catalogue settings — Flores Solares — Árcula",
    );
  });

  it("drops blank segments and trims the rest", () => {
    expect(pageTitle("  Catalogue settings  ", "   ")).toBe(
      "Catalogue settings — Árcula",
    );
    expect(pageTitle("  ", " Flores Solares ")).toBe("Flores Solares — Árcula");
  });

  it("answers null when every segment is blank", () => {
    expect(pageTitle()).toBeNull();
    expect(pageTitle("", "")).toBeNull();
    expect(pageTitle("   ", "\n\t")).toBeNull();
  });
});
