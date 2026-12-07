// The PDF-settings service at the transport boundary: the builder sends the
// whole object (or null) and reads the answer through the shared response
// schema, so a reshaped server document is a parse failure here rather than a
// baseline the draft silently trusts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultPdfSettings } from "@arcula/shared";
import { catalogueService } from "@/services/catalogueService";

const stubFetch = (response: Response) => {
  const fetchMock = vi.fn(() => Promise.resolve(response));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("catalogueService.putPdfSettings", () => {
  it("PUTs the whole object and parses the stored value and stamp", async () => {
    const settings = { ...defaultPdfSettings("catalogue"), cover: false };
    const updatedAt = { seconds: 1_700_000_000, nanoseconds: 0 };
    const fetchMock = stubFetch(answer({ pdfSettings: settings, updatedAt }));

    await expect(
      catalogueService.putPdfSettings("abc", settings),
    ).resolves.toEqual({ pdfSettings: settings, updatedAt });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/catalogues/abc/pdf-settings",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      },
    );
  });

  it("sends null for a reset and keeps the null answer", async () => {
    const fetchMock = stubFetch(
      answer({ pdfSettings: null, updatedAt: { seconds: 2, nanoseconds: 0 } }),
    );

    await expect(catalogueService.putPdfSettings("abc", null)).resolves.toEqual(
      {
        pdfSettings: null,
        updatedAt: { seconds: 2, nanoseconds: 0 },
      },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/catalogues/abc/pdf-settings",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "null",
      },
    );
  });
});
