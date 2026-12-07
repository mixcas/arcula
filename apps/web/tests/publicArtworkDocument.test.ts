// The public Artwork page at the server-document seam: a real route table, a
// real React render, the real services and folds, and only the host's inputs
// faked — a fixed origin, fixed client assets, a fixed session and a transport
// that answers at the API boundary. The assertions are the document a crawler
// receives and the status it is answered with, not React internals.
import { describe, expect, it } from "vitest";

import { render, type RenderPageInput } from "@/entry-server";
import { PRODUCT_NAME } from "@arcula/shared";

import {
  PUBLIC_ARTWORK_ID,
  PUBLIC_CATALOGUE_ID,
  apiErrorResponse,
  artworkWire,
  catalogueWire,
  jsonResponse,
  recordingTransport,
  type RecordingTransport,
} from "./helpers/publicApi";

const ORIGIN = "https://arcula.test";
const ASSETS = {
  scripts: ["/assets/entry-client-abc123.js"],
  styles: ["/assets/entry-client-abc123.css"],
};
const CATALOGUE_PATH = `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`;
const ARTWORK_PATH = `${CATALOGUE_PATH}/artworks/${PUBLIC_ARTWORK_ID}`;
const CANONICAL_PATH = `/catalogue/flores-solares-${PUBLIC_CATALOGUE_ID}/artwork/bodeg-n-${PUBLIC_ARTWORK_ID}`;

const signedIn = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};

const renderArtwork = (
  transport: RecordingTransport["transport"],
  overrides: Partial<RenderPageInput> = {},
) =>
  render({
    // The bare ids are a non-canonical address on purpose: the published URL
    // must come from the loaded documents' slugs, never from the request.
    url: `/catalogue/${PUBLIC_CATALOGUE_ID}/artwork/${PUBLIC_ARTWORK_ID}`,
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
  catalogueOverrides: Record<string, unknown> = {},
  artworkOverrides: Record<string, unknown> = {},
): RecordingTransport =>
  recordingTransport((path) => {
    if (path === CATALOGUE_PATH) {
      return jsonResponse(catalogueWire(catalogueOverrides));
    }
    if (path === ARTWORK_PATH) {
      return jsonResponse(artworkWire(artworkOverrides));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("the public Artwork document", () => {
  it("answers the title, factual description, article tags and canonical URL in the first response", async () => {
    const { transport } = readyTransport();

    const result = await renderArtwork(transport);

    expect(result.status).toBe(200);
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(titles(result.html!)).toEqual(["Bodegón — Flores Solares — Árcula"]);
    expect(metaContent(result.html!, "description")).toBe(
      "Bodegón by María López — from the catalogue Flores Solares.",
    );
    expect(metaContent(result.html!, "og:title")).toBe(
      "Bodegón — Flores Solares — Árcula",
    );
    expect(metaContent(result.html!, "og:description")).toBe(
      "Bodegón by María López — from the catalogue Flores Solares.",
    );
    expect(metaContent(result.html!, "og:url")).toBe(
      `${ORIGIN}${CANONICAL_PATH}`,
    );
    expect(metaContent(result.html!, "og:type")).toBe("article");
    expect(socialTags(result.html!)).toHaveLength(5);
    // The work is in the markup before any script runs.
    expect(result.html).toContain("Bodegón");
    expect(result.html).toContain("María López");
  });

  it("reads the Catalogue first and the work only once it is public", async () => {
    const { transport, calls } = readyTransport();

    await renderArtwork(transport);

    expect(calls.map((call) => call.path)).toEqual([
      CATALOGUE_PATH,
      ARTWORK_PATH,
    ]);
  });

  it("answers a private Catalogue with 403 and never names it", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return apiErrorResponse(403, "forbidden", "Missing permissions.");
      }
      throw new Error(`a private Catalogue must not read ${path}`);
    });

    const result = await renderArtwork(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This catalogue is private.");
    expect(result.html).not.toContain("Flores Solares");
    expect(result.html).not.toContain("Bodegón");
    expect(calls.map((call) => call.path)).toEqual([CATALOGUE_PATH]);
  });

  it("shows an owner their own private Catalogue as private, without its words", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return jsonResponse(
          catalogueWire({
            isPublic: false,
            name: "Secret Vault",
            description: "Words nobody outside may read.",
          }),
        );
      }
      throw new Error(`a private Catalogue must not read ${path}`);
    });

    const result = await renderArtwork(transport, { session: signedIn });

    expect(result.status).toBe(403);
    expect(result.html).toContain("This catalogue is private.");
    expect(result.html).not.toContain("Secret Vault");
    expect(result.html).not.toContain("Words nobody outside may read.");
    expect(calls.map((call) => call.path)).toEqual([CATALOGUE_PATH]);
  });

  it("names the locked Catalogue on its lock screen, with 403, and reads no work", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return apiErrorResponse(
          403,
          "password-required",
          "This catalogue is protected",
          { catalogueName: "Flores Solares" },
        );
      }
      throw new Error(`a locked Catalogue must not read ${path}`);
    });

    const result = await renderArtwork(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual(["Flores Solares — Árcula"]);
    expect(result.html).toContain("is protected");
    expect(result.html).toContain("Flores Solares");
    expect(result.html).not.toContain("Bodegón");
    expect(calls.map((call) => call.path)).toEqual([CATALOGUE_PATH]);
  });

  it("answers a missing work with 404 and the brand alone", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return jsonResponse(catalogueWire());
      }
      if (path === ARTWORK_PATH) {
        return apiErrorResponse(
          404,
          "not-found",
          "The artwork does not exist.",
        );
      }
      throw new Error(`unexpected read: ${path}`);
    });

    const result = await renderArtwork(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This artwork is not available.");
    expect(result.html).not.toContain("Bodegón");
  });

  it("answers a missing Catalogue with 404 and the brand alone", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return apiErrorResponse(
          404,
          "not-found",
          "The catalogue does not exist.",
        );
      }
      throw new Error(`a missing Catalogue must not read ${path}`);
    });

    const result = await renderArtwork(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    // The page speaks about the work in the address bar; a missing parent and
    // a missing work are the same refusal to a visitor.
    expect(result.html).toContain("This artwork is not available.");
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

    const result = await renderArtwork(transport);

    for (const marker of Object.values(markers)) {
      expect(result.html).not.toContain(marker);
    }
  });
});
