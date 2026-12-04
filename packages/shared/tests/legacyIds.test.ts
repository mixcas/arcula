// The one legacy-id rule: what a pre-short-id row's id looks like, and how its
// ten-character address is derived from it. The API redirect and the operator
// tool both read this definition, so it is asserted here once rather than
// restated at each call site.

import { describe, expect, it } from "vitest";
import { ID_LENGTH, LEGACY_ID_RE, isLegacyId, shortIdFromLegacy } from "../src";

describe("LEGACY_ID_RE / isLegacyId", () => {
  it("accepts exactly 32 lowercase hexadecimal characters", () => {
    expect(LEGACY_ID_RE.test("743b2238c86f425182cc06c6b68ef95c")).toBe(true);
    expect(isLegacyId("743b2238c86f425182cc06c6b68ef95c")).toBe(true);
  });

  it("rejects an uppercase hex id — a case-flipped link is not found", () => {
    expect(isLegacyId("743B2238C86F425182CC06C6B68EF95C")).toBe(false);
  });

  it("rejects ids one character short or long", () => {
    expect(isLegacyId("743b2238c86f425182cc06c6b68ef95")).toBe(false);
    expect(isLegacyId("743b2238c86f425182cc06c6b68ef95c0")).toBe(false);
  });

  it("rejects a 32-character string with a non-hex character", () => {
    expect(isLegacyId("743b2238c86f425182cc06c6b68ef95g")).toBe(false);
  });

  it("rejects the ten-character short address", () => {
    expect(isLegacyId("743b2238c8")).toBe(false);
  });
});

describe("shortIdFromLegacy", () => {
  it("returns the first ID_LENGTH characters of the legacy id", () => {
    expect(shortIdFromLegacy("743b2238c86f425182cc06c6b68ef95c")).toBe(
      "743b2238c8",
    );
    expect(shortIdFromLegacy("743b2238c86f425182cc06c6b68ef95c")).toHaveLength(
      ID_LENGTH,
    );
  });
});
