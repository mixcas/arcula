import { describe, expect, it } from "vitest";

import {
  artworkLoader,
  catalogueLoader,
  loadCatalogue,
  publicStatusOf,
  respond,
  transportOf,
} from "@/public/publicLoaders";
import { browserTransport } from "@/services/api";
import {
  apiErrorResponse,
  artworkPageWire,
  artworkWire,
  catalogueWire,
  jsonResponse,
  recordingTransport,
  PUBLIC_CATALOGUE_ID,
  PUBLIC_ARTWORK_ID,
} from "./helpers/publicApi";

describe("the injected transport", () => {
  it("returns the host's transport, and falls back to fetch", () => {
    const injected = () => Promise.resolve(new Response());
    expect(transportOf({ transport: injected })).toBe(injected);
    expect(transportOf(undefined)).toBe(browserTransport);
  });
});

describe("the public loader status map", () => {
  it.each([
    [{ status: "ready", value: {} }, 200],
    [{ status: "private" }, 403],
    [{ status: "locked" }, 403],
    [{ status: "notFound" }, 404],
    [{ status: "invalid" }, 404],
    [{ status: "error" }, 500],
  ] as const)("answers %o with %i", (state, status) => {
    expect(publicStatusOf(state)).toBe(status);
  });

  it("wraps the state and its status in React Router's response", () => {
    const result = respond({ status: "private" });
    expect(result.init?.status).toBe(403);
    expect(result.data).toEqual({ status: "private" });
  });
});

describe("loadCatalogue", () => {
  it("sorts and projects every work before the state is ready", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return jsonResponse(catalogueWire());
      }
      return jsonResponse(
        artworkPageWire([
          artworkWire({
            id: PUBLIC_ARTWORK_ID,
            title: "Zeta",
            notes: "MARKER-NOTES",
          }),
          artworkWire({
            id: `${PUBLIC_ARTWORK_ID}2`,
            title: "Alpha",
            currentValue: "MARKER-VALUE",
          }),
        ]),
      );
    });

    const state = await loadCatalogue(transport, PUBLIC_CATALOGUE_ID);

    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.value.artworks.map((work) => work.title)).toEqual([
      "Alpha",
      "Zeta",
    ]);
    expect(JSON.stringify(state.value)).not.toContain("MARKER-");
    expect(calls.map((call) => call.path)).toEqual([
      `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`,
      `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}/artworks`,
    ]);
  });
});

describe("catalogueLoader", () => {
  it("answers an empty address as invalid without touching the transport", async () => {
    const { transport, calls } = recordingTransport(() => {
      throw new Error("an empty address must not read");
    });

    const result = await catalogueLoader({
      request: new Request("https://arcula.test/catalogue/"),
      params: { catalogueId: "" },
      context: { transport },
    });

    expect(result.init?.status).toBe(404);
    expect(result.data).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("reads through the injected transport and wraps ready in a 200", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return jsonResponse(catalogueWire());
      }
      return jsonResponse(
        artworkPageWire([artworkWire({ id: PUBLIC_ARTWORK_ID })]),
      );
    });

    const result = await catalogueLoader({
      request: new Request("https://arcula.test/catalogue/x"),
      params: { catalogueId: `flores-solares-${PUBLIC_CATALOGUE_ID}` },
      context: { transport },
    });

    expect(result.init?.status).toBe(200);
    expect(result.data).toMatchObject({
      status: "ready",
      value: { catalogue: { name: "Flores Solares" } },
    });
  });

  it("maps a refused read through publicFailure and answers its status", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(403, "forbidden", "denied"),
    );

    const result = await catalogueLoader({
      request: new Request("https://arcula.test/catalogue/x"),
      params: { catalogueId: PUBLIC_CATALOGUE_ID },
      context: { transport },
    });

    expect(result.init?.status).toBe(403);
    expect(result.data).toEqual({ status: "private" });
  });
});

describe("artworkLoader", () => {
  const artworkPath = `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}/artworks/${PUBLIC_ARTWORK_ID}`;

  it("answers an empty address as invalid without touching the transport", async () => {
    const { transport, calls } = recordingTransport(() => {
      throw new Error("an empty address must not read");
    });

    const emptyArtwork = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/"),
      params: {
        catalogueId: `flores-solares-${PUBLIC_CATALOGUE_ID}`,
        artworkId: "",
      },
      context: { transport },
    });
    const emptyCatalogue = await artworkLoader({
      request: new Request("https://arcula.test/catalogue//artwork/x"),
      params: { catalogueId: "", artworkId: `bodeg-n-${PUBLIC_ARTWORK_ID}` },
      context: { transport },
    });

    expect(emptyArtwork.init?.status).toBe(404);
    expect(emptyArtwork.data).toEqual({ status: "invalid" });
    expect(emptyCatalogue.init?.status).toBe(404);
    expect(emptyCatalogue.data).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("reads the Catalogue first and then the work, ready in a 200", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return jsonResponse(catalogueWire());
      }
      if (path === artworkPath) {
        return jsonResponse(artworkWire());
      }
      throw new Error(`unexpected read: ${path}`);
    });

    const result = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/y"),
      params: {
        catalogueId: `flores-solares-${PUBLIC_CATALOGUE_ID}`,
        artworkId: `bodeg-n-${PUBLIC_ARTWORK_ID}`,
      },
      context: { transport },
    });

    expect(result.init?.status).toBe(200);
    expect(result.data).toMatchObject({
      status: "ready",
      value: {
        catalogue: { name: "Flores Solares" },
        artwork: { title: "Bodegón" },
      },
    });
    expect(calls.map((call) => call.path)).toEqual([
      `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`,
      artworkPath,
    ]);
  });

  it("projects the five visitor-private fields before the state is ready", async () => {
    const markers = {
      notes: "MARKER-NOTES",
      provenance: "MARKER-PROVENANCE",
      condition: "MARKER-CONDITION",
      acquisitionPrice: "MARKER-ACQUISITION-PRICE",
      currentValue: "MARKER-CURRENT-VALUE",
    };
    const { transport } = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return jsonResponse(catalogueWire());
      }
      return jsonResponse(artworkWire(markers));
    });

    const result = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/y"),
      params: {
        catalogueId: PUBLIC_CATALOGUE_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport },
    });

    expect(JSON.stringify(result.data)).not.toContain("MARKER-");
  });

  it("answers a missing work with 404 and a private Catalogue with 403", async () => {
    const missing = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return jsonResponse(catalogueWire());
      }
      return apiErrorResponse(404, "not-found", "The artwork does not exist.");
    });
    const privateCatalogue = recordingTransport((path) => {
      if (path === `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`) {
        return apiErrorResponse(403, "forbidden", "Missing permissions.");
      }
      throw new Error(`a private Catalogue must not read ${path}`);
    });

    const missingResult = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/y"),
      params: {
        catalogueId: PUBLIC_CATALOGUE_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport: missing.transport },
    });
    const privateResult = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/y"),
      params: {
        catalogueId: PUBLIC_CATALOGUE_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport: privateCatalogue.transport },
    });

    expect(missingResult.init?.status).toBe(404);
    expect(missingResult.data).toEqual({ status: "notFound" });
    expect(privateResult.init?.status).toBe(403);
    expect(privateResult.data).toEqual({ status: "private" });
    expect(privateCatalogue.calls.map((call) => call.path)).toEqual([
      `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`,
    ]);
  });

  it("names the Catalogue on a locked read and answers 403", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(
        403,
        "password-required",
        "This catalogue is protected",
        {
          catalogueName: "Flores Solares",
        },
      ),
    );

    const result = await artworkLoader({
      request: new Request("https://arcula.test/catalogue/x/artwork/y"),
      params: {
        catalogueId: PUBLIC_CATALOGUE_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport },
    });

    expect(result.init?.status).toBe(403);
    expect(result.data).toEqual({
      status: "locked",
      catalogueName: "Flores Solares",
    });
  });
});
