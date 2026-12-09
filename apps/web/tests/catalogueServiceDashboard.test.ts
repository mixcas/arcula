// The dashboard list at the transport boundary: `getUserCatalogues` parses
// with the dashboard contract, so a row the API answers without its live
// artwork count fails here rather than reaching the cards as zero.
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogueService } from "@/services/catalogueService";

const stubFetch = (response: Response) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(response)),
  );
};

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const row = {
  id: "cccccccccccccccccccc",
  name: "Flores Solares",
  kind: "collection",
  userId: "uuuuuuuuuuuuuuuuuuuu",
  isPublic: true,
  role: "owner",
  artworkCount: 3,
  coverUrls: [],
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 2, nanoseconds: 0 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("catalogueService.getUserCatalogues", () => {
  it("parses the dashboard list and keeps the required count", async () => {
    stubFetch(answer([row]));

    await expect(catalogueService.getUserCatalogues()).resolves.toEqual([row]);
  });

  it("rejects a row without the count instead of reading it as zero", async () => {
    const withoutCount: Record<string, unknown> = { ...row };
    delete withoutCount.artworkCount;
    stubFetch(answer([withoutCount]));

    await expect(catalogueService.getUserCatalogues()).rejects.toThrow();
  });
});
