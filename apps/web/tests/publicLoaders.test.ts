import { describe, expect, it } from "vitest";

import {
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
