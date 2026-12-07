// The public Catalogue page at the server-document seam: a real route table,
// a real React render, the real services and folds, and only the host's inputs
// faked — a fixed origin, fixed client assets, a fixed session and a transport
// that answers at the API boundary. The assertions are the document a crawler
// receives and the status it is answered with, not React internals.
import { describe, expect, it } from "vitest";

import { render, type RenderPageInput } from "@/entry-server";
import { PRODUCT_NAME } from "@arcula/shared";

import {
  DOCUMENT_ASSETS,
  DOCUMENT_ORIGIN,
  PUBLIC_ARTWORK_ID,
  PUBLIC_ARTWORK_ID_2,
  PUBLIC_CATALOGUE_ID,
  apiErrorResponse,
  artworkPageWire,
  artworkWire,
  catalogueWire,
  jsonResponse,
  metaContent,
  recordingTransport,
  titles,
  type RecordingTransport,
} from "./helpers/publicApi";

const CATALOGUE_PATH = `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`;
const ARTWORKS_PATH = `${CATALOGUE_PATH}/artworks`;

const signedIn = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};

const renderCatalogue = (
  transport: RecordingTransport["transport"],
  overrides: Partial<RenderPageInput> = {},
) =>
  render({
    url: `/catalogue/${PUBLIC_CATALOGUE_ID}`,
    cookies: "",
    session: null,
    origin: DOCUMENT_ORIGIN,
    assets: DOCUMENT_ASSETS,
    transport,
    ...overrides,
  });

const readyTransport = (
  catalogueOverrides: Record<string, unknown> = {},
  works: Record<string, unknown>[] = [artworkWire()],
): RecordingTransport =>
  recordingTransport((path) => {
    if (path === CATALOGUE_PATH) {
      return jsonResponse(catalogueWire(catalogueOverrides));
    }
    if (path === ARTWORKS_PATH) {
      return jsonResponse(artworkPageWire(works));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("the public Catalogue document", () => {
  it("answers the name, description, works and website head in the first response", async () => {
    const { transport } = readyTransport(
      { description: "A handful of sunscapes." },
      [
        artworkWire({ id: PUBLIC_ARTWORK_ID, title: "Bodegón" }),
        artworkWire({ id: PUBLIC_ARTWORK_ID_2, title: "Estudio" }),
      ],
    );

    const result = await renderCatalogue(transport);

    expect(result.status).toBe(200);
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(titles(result.html!)).toEqual(["Flores Solares — Árcula"]);
    expect(metaContent(result.html!, "description")).toBe(
      "A handful of sunscapes.",
    );
    expect(metaContent(result.html!, "og:title")).toBe(
      "Flores Solares — Árcula",
    );
    expect(metaContent(result.html!, "og:description")).toBe(
      "A handful of sunscapes.",
    );
    expect(metaContent(result.html!, "og:url")).toBe(
      `${DOCUMENT_ORIGIN}/catalogue/flores-solares-${PUBLIC_CATALOGUE_ID}`,
    );
    expect(metaContent(result.html!, "og:type")).toBe("website");
    // The works are in the markup before any script runs.
    expect(result.html).toContain("Bodegón");
    expect(result.html).toContain("Estudio");
  });

  it("reads the Catalogue first and its works only once it is public", async () => {
    const { transport, calls } = readyTransport();

    await renderCatalogue(transport);

    expect(calls.map((call) => call.path)).toEqual([
      CATALOGUE_PATH,
      ARTWORKS_PATH,
    ]);
  });

  it("answers a private Catalogue with 403 and never names it", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === CATALOGUE_PATH) {
        return apiErrorResponse(403, "forbidden", "Missing permissions.");
      }
      throw new Error(`a private Catalogue must not read ${path}`);
    });

    const result = await renderCatalogue(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This catalogue is private.");
    expect(result.html).not.toContain("Flores Solares");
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

    const result = await renderCatalogue(transport, { session: signedIn });

    expect(result.status).toBe(403);
    expect(result.html).toContain("This catalogue is private.");
    expect(result.html).not.toContain("Secret Vault");
    expect(result.html).not.toContain("Words nobody outside may read.");
    expect(calls.map((call) => call.path)).toEqual([CATALOGUE_PATH]);
  });

  it("names a locked Catalogue on its lock screen, with 403", async () => {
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

    const result = await renderCatalogue(transport);

    expect(result.status).toBe(403);
    expect(titles(result.html!)).toEqual(["Flores Solares — Árcula"]);
    expect(result.html).toContain("is protected");
    expect(result.html).toContain("Flores Solares");
    expect(calls.map((call) => call.path)).toEqual([CATALOGUE_PATH]);
  });

  it("lets a grant holder through to the unlocked page", async () => {
    const { transport } = readyTransport();

    const result = await renderCatalogue(transport, {
      cookies: "arcula-catalogue-grant=valid",
    });

    expect(result.status).toBe(200);
    expect(result.html).toContain("Bodegón");
    expect(result.html).not.toContain("This catalogue is protected");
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

    const result = await renderCatalogue(transport);

    expect(result.status).toBe(404);
    expect(titles(result.html!)).toEqual([PRODUCT_NAME]);
    expect(result.html).toContain("This catalogue is not available.");
  });

  it("does not print a work's availability, though the read now carries it", async () => {
    const { transport } = readyTransport(
      { artworkFields: { availability: true } },
      [artworkWire({ availability: "on-consignment" })],
    );

    const result = await renderCatalogue(transport);

    expect(result.status).toBe(200);
    expect(result.html).not.toContain("On consignment");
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

    const result = await renderCatalogue(transport);

    for (const marker of Object.values(markers)) {
      expect(result.html).not.toContain(marker);
    }
  });
});
