// The public Selection page at the server-document seam: a real route table, a
// real React render, the real services and folds, and only the host's inputs
// faked — a fixed origin, fixed client assets, a fixed session and a transport
// that answers at the API boundary. The assertions are the document a crawler
// receives and the status it is answered with, not React internals.
import { describe, expect, it } from "vitest";

import { render, type RenderPageInput } from "@/entry-server";
import { PRODUCT_NAME } from "@arcula/shared";

import {
  PUBLIC_ARTWORK_ID,
  PUBLIC_ARTWORK_ID_2,
  PUBLIC_SELECTION_ID,
  apiErrorResponse,
  artworkWire,
  jsonResponse,
  recordingTransport,
  selectionWire,
  selectionWorksWire,
  type RecordingTransport,
} from "./helpers/publicApi";

const ORIGIN = "https://arcula.test";
const ASSETS = {
  scripts: ["/assets/entry-client-abc123.js"],
  styles: ["/assets/entry-client-abc123.css"],
};
const SELECTION_PATH = `/api/v1/selections/${PUBLIC_SELECTION_ID}`;
const WORKS_PATH = `${SELECTION_PATH}/artworks`;

const signedIn = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};

const renderSelection = (
  transport: RecordingTransport["transport"],
  overrides: Partial<RenderPageInput> = {},
) =>
  render({
    url: `/selection/${PUBLIC_SELECTION_ID}`,
    cookies: "",
    session: null,
    origin: ORIGIN,
    assets: ASSETS,
    transport,
    ...overrides,
  });

const titles = (html: string): string[] =>
  Array.from(html.matchAll(/<title>(.*?)<\/title>/g), (match) => match[1]);

const metaContent = (html: string, property: string): string | null => {
  const pattern = new RegExp(
    `<meta (?:property|name)="${property}" content="([^"]*)"`,
  );
  return html.match(pattern)?.[1] ?? null;
};

const readyTransport = (
  selectionOverrides: Record<string, unknown> = {},
  works: Record<string, unknown>[] = [artworkWire()],
): RecordingTransport =>
  recordingTransport((path) => {
    if (path === SELECTION_PATH) {
      return jsonResponse(selectionWire(selectionOverrides));
    }
    if (path === WORKS_PATH) {
      return jsonResponse(selectionWorksWire(works));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("the public Selection document", () => {
  it("answers the name, description, works and website head in the first response", async () => {
    const { transport } = readyTransport({}, [
      artworkWire({ id: PUBLIC_ARTWORK_ID_2, title: "Bravo" }),
      artworkWire({ id: PUBLIC_ARTWORK_ID, title: "Alpha" }),
    ]);

    const result = await renderSelection(transport);

    expect(result.status).toBe(200);
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(titles(result.html!)).toEqual([
      "Winter shortlist — Flores Solares — Árcula",
    ]);
    expect(metaContent(result.html!, "description")).toBe(
      "Twelve works for the fair.",
    );
    expect(metaContent(result.html!, "og:title")).toBe(
      "Winter shortlist — Flores Solares — Árcula",
    );
    expect(metaContent(result.html!, "og:description")).toBe(
      "Twelve works for the fair.",
    );
    expect(metaContent(result.html!, "og:url")).toBe(
      `${ORIGIN}/selection/winter-shortlist-${PUBLIC_SELECTION_ID}`,
    );
    expect(metaContent(result.html!, "og:type")).toBe("website");
    // The works are in the markup before any script runs, in the order the
    // server answered them.
    expect(result.html).toContain("Bravo");
    expect(result.html).toContain("Alpha");
    expect(result.html!.indexOf("Bravo")).toBeLessThan(
      result.html!.indexOf("Alpha"),
    );
  });

  it("reads the Selection first and its works only behind it", async () => {
    const { transport, calls } = readyTransport();

    await renderSelection(transport);

    expect(calls.map((call) => call.path)).toEqual([
      SELECTION_PATH,
      WORKS_PATH,
    ]);
  });

  it("answers a private Selection a visitor cannot read as 404, naming nothing", async () => {
    // The API folds a private or hidden Selection into the same 404 a deleted
    // one gets: it must not confirm the document exists. The ticket's "private
    // is 403" shorthand is the Catalogue's rule, not the Selection's.
    const { transport, calls } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(404, "not-found", "No such selection.");
      }
      throw new Error(`a hidden Selection must not read ${path}`);
    });

    const result = await renderSelection(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This selection is not available.");
    expect(result.html).not.toContain("Winter shortlist");
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("lets a member of the source Catalogue preview their private Selection", async () => {
    // The API answers a member with the document, not a refusal. The page must
    // render it — its own gate, never the source Catalogue's visibility.
    const { transport } = readyTransport({
      selection: {
        id: PUBLIC_SELECTION_ID,
        name: "Winter shortlist",
        description: "Twelve works for the fair.",
        isPublic: false,
      },
    });

    const result = await renderSelection(transport, { session: signedIn });

    expect(result.status).toBe(200);
    expect(titles(result.html!)).toEqual([
      "Winter shortlist — Flores Solares — Árcula",
    ]);
    expect(result.html).toContain("Twelve works for the fair.");
    expect(result.html).toContain("Bodegón");
  });

  it("names a locked Selection on its lock screen, with 403", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(
          403,
          "password-required",
          "This selection is protected",
          { selectionName: "Winter shortlist" },
        );
      }
      throw new Error(`a locked Selection must not read ${path}`);
    });

    const result = await renderSelection(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual(["Winter shortlist — Árcula"]);
    // React splits the text nodes with comment markers, so the sentence is
    // asserted by its stable middle and the name rather than as one string.
    expect(result.html).toContain("is protected");
    expect(result.html).toContain("Winter shortlist");
    expect(result.html).toContain("Unlock");
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("lets a grant holder through to the unlocked page", async () => {
    const { transport } = readyTransport();

    const result = await renderSelection(transport, {
      cookies: "arcula-selection-grant=valid",
    });

    expect(result.status).toBe(200);
    expect(result.html).toContain("Bodegón");
    expect(result.html).not.toContain("This selection is protected");
  });

  it("answers a missing Selection with 404 and the brand alone", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(
          404,
          "not-found",
          "The selection does not exist.",
        );
      }
      throw new Error(`a missing Selection must not read ${path}`);
    });

    const result = await renderSelection(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This selection is not available.");
  });

  it("projects the visitor-private artwork fields out of the document", async () => {
    const markers = {
      notes: "MARKER-NOTES",
      provenance: "MARKER-PROVENANCE",
      condition: "MARKER-CONDITION",
      acquisitionPrice: "MARKER-ACQUISITION-PRICE",
      currentValue: "MARKER-CURRENT-VALUE",
    };
    const { transport } = readyTransport({}, [artworkWire(markers)]);

    const result = await renderSelection(transport);

    for (const marker of Object.values(markers)) {
      expect(result.html).not.toContain(marker);
    }
  });

  it("answers a broken read with 500 and the brand, not a fake document", async () => {
    const { transport } = recordingTransport(() => {
      throw new TypeError("fetch failed");
    });

    const result = await renderSelection(transport);

    expect(result.status).toBe(500);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("Could not load this selection");
  });
});
