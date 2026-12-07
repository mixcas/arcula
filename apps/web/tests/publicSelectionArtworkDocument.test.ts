// The public Selection-artwork page at the server-document seam: a real route
// table, a real React render, the real services and folds, and only the host's
// inputs faked — a fixed origin, fixed client assets, a fixed session and a
// transport that answers at the API boundary. The assertions are the document a
// crawler receives and the status it is answered with, not React internals.
import { describe, expect, it } from "vitest";

import { render, type RenderPageInput } from "@/entry-server";
import { PRODUCT_NAME } from "@arcula/shared";

import {
  PUBLIC_ARTWORK_ID,
  PUBLIC_SELECTION_ID,
  apiErrorResponse,
  artworkWire,
  jsonResponse,
  recordingTransport,
  selectionWire,
  type RecordingTransport,
} from "./helpers/publicApi";

const ORIGIN = "https://arcula.test";
const ASSETS = {
  scripts: ["/assets/entry-client-abc123.js"],
  styles: ["/assets/entry-client-abc123.css"],
};
const SELECTION_PATH = `/api/v1/selections/${PUBLIC_SELECTION_ID}`;
const ARTWORK_PATH = `${SELECTION_PATH}/artworks/${PUBLIC_ARTWORK_ID}`;
const CANONICAL_PATH = `/selection/winter-shortlist-${PUBLIC_SELECTION_ID}/artwork/bodeg-n-${PUBLIC_ARTWORK_ID}`;

const signedIn = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};

const renderSelectionArtwork = (
  transport: RecordingTransport["transport"],
  overrides: Partial<RenderPageInput> = {},
) =>
  render({
    // The bare ids are a non-canonical address on purpose: the published URL
    // must come from the loaded documents' slugs, never from the request.
    url: `/selection/${PUBLIC_SELECTION_ID}/artwork/${PUBLIC_ARTWORK_ID}`,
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

const socialTags = (html: string): string[] =>
  Array.from(
    html.matchAll(
      /<meta (?:property|name)="(?:description|og:[^"]+)" content="[^"]*"/g,
    ),
    (match) => match[0],
  );

const readyTransport = (
  selectionOverrides: Record<string, unknown> = {},
  artworkOverrides: Record<string, unknown> = {},
): RecordingTransport =>
  recordingTransport((path) => {
    if (path === SELECTION_PATH) {
      return jsonResponse(selectionWire(selectionOverrides));
    }
    if (path === ARTWORK_PATH) {
      return jsonResponse(artworkWire(artworkOverrides));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("the public Selection-artwork document", () => {
  it("answers the work's title, factual description, article tags and canonical URL in the first response", async () => {
    const { transport } = readyTransport();

    const result = await renderSelectionArtwork(transport);

    expect(result.status).toBe(200);
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(titles(result.html!)).toEqual([
      "Bodegón — Winter shortlist — Árcula",
    ]);
    expect(metaContent(result.html!, "description")).toBe(
      "Bodegón by María López — from the selection Winter shortlist.",
    );
    expect(metaContent(result.html!, "og:title")).toBe(
      "Bodegón — Winter shortlist — Árcula",
    );
    expect(metaContent(result.html!, "og:description")).toBe(
      "Bodegón by María López — from the selection Winter shortlist.",
    );
    expect(metaContent(result.html!, "og:url")).toBe(
      `${ORIGIN}${CANONICAL_PATH}`,
    );
    expect(metaContent(result.html!, "og:type")).toBe("article");
    expect(socialTags(result.html!)).toHaveLength(5);
    // The work and its Selection are in the markup before any script runs.
    expect(result.html).toContain("Bodegón");
    expect(result.html).toContain("Winter shortlist");
  });

  it("reads the Selection first and the one work only behind it, never the works list", async () => {
    const { transport, calls } = readyTransport();

    await renderSelectionArtwork(transport);

    expect(calls.map((call) => call.path)).toEqual([
      SELECTION_PATH,
      ARTWORK_PATH,
    ]);
  });

  it("answers a private Selection a visitor cannot read as 404, naming nothing", async () => {
    // The API folds a private or hidden Selection into the same 404 a deleted
    // one gets: it must not confirm the document exists, and the work behind it
    // is never requested.
    const { transport, calls } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(404, "not-found", "No such selection.");
      }
      throw new Error(`a hidden Selection must not read ${path}`);
    });

    const result = await renderSelectionArtwork(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This artwork is not available.");
    expect(result.html).not.toContain("Winter shortlist");
    expect(result.html).not.toContain("Bodegón");
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("lets a member of the source Catalogue preview their private Selection", async () => {
    // The API answers a member with the document, not a refusal. The Selection
    // is the gate, never the source Catalogue's visibility.
    const { transport } = readyTransport({
      selection: {
        id: PUBLIC_SELECTION_ID,
        name: "Winter shortlist",
        description: "Twelve works for the fair.",
        isPublic: false,
      },
    });

    const result = await renderSelectionArtwork(transport, {
      session: signedIn,
    });

    expect(result.status).toBe(200);
    expect(titles(result.html!)).toEqual([
      "Bodegón — Winter shortlist — Árcula",
    ]);
    expect(result.html).toContain("Bodegón");
  });

  it("names a locked Selection on its lock screen, with 403, and reads no work", async () => {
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

    const result = await renderSelectionArtwork(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual(["Winter shortlist — Árcula"]);
    // React splits the text nodes with comment markers, so the sentence is
    // asserted by its stable middle and the name rather than as one string.
    expect(result.html).toContain("is protected");
    expect(result.html).toContain("Winter shortlist");
    expect(result.html).toContain("Unlock");
    expect(result.html).not.toContain("Bodegón");
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("answers a work the Selection does not curate with 404 and the brand alone", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return jsonResponse(selectionWire());
      }
      if (path === ARTWORK_PATH) {
        return apiErrorResponse(404, "not-found", "No such artwork.");
      }
      throw new Error(`unexpected read: ${path}`);
    });

    const result = await renderSelectionArtwork(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This artwork is not available.");
    expect(result.html).not.toContain("Bodegón");
  });

  it("projects the five visitor-private artwork fields out of the document", async () => {
    const markers = {
      notes: "MARKER-NOTES",
      provenance: "MARKER-PROVENANCE",
      condition: "MARKER-CONDITION",
      acquisitionPrice: "MARKER-ACQUISITION-PRICE",
      currentValue: "MARKER-CURRENT-VALUE",
    };
    const { transport } = readyTransport({}, markers);

    const result = await renderSelectionArtwork(transport);

    for (const marker of Object.values(markers)) {
      expect(result.html).not.toContain(marker);
    }
  });

  it("answers a broken read with 500 and the brand, not a fake document", async () => {
    const { transport } = recordingTransport(() => {
      throw new TypeError("fetch failed");
    });

    const result = await renderSelectionArtwork(transport);

    expect(result.status).toBe(500);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("Could not load this artwork");
  });
});
