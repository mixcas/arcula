// The public Selection loader at its seam: the real service calls, the real
// wire schemas and the real folds, with only the HTTP boundary faked. The
// assertions are the state the page receives and the status it answers, not the
// shape of the loader's internals.
//
// The API answers a private Selection to a visitor as the same `404` a deleted
// one gets (it deliberately does not confirm the document), so the visitor's
// `notFound` is pinned here. A member of the source Catalogue reads the same
// document and it is `ready` — the loader must not add an `isPublic` gate the
// API already made.
import { describe, expect, it } from "vitest";

import {
  loadSelection,
  loadSelectionArtwork,
  selectionArtworkLoader,
  selectionLoader,
} from "@/public/publicSelectionLoaders";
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
} from "./helpers/publicApi";

const SELECTION_PATH = `/api/v1/selections/${PUBLIC_SELECTION_ID}`;
const WORKS_PATH = `${SELECTION_PATH}/artworks`;
const ARTWORK_PATH = `${WORKS_PATH}/${PUBLIC_ARTWORK_ID}`;

const readyTransport = (
  selectionOverrides: Record<string, unknown> = {},
  works: Record<string, unknown>[] = [artworkWire()],
) =>
  recordingTransport((path) => {
    if (path === SELECTION_PATH) {
      return jsonResponse(selectionWire(selectionOverrides));
    }
    if (path === WORKS_PATH) {
      return jsonResponse(selectionWorksWire(works));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("loadSelection", () => {
  it("reads the Selection first and its works only once it is readable", async () => {
    const { transport, calls } = readyTransport();

    await loadSelection(transport, PUBLIC_SELECTION_ID);

    expect(calls.map((call) => call.path)).toEqual([
      SELECTION_PATH,
      WORKS_PATH,
    ]);
  });

  it("carries the works in the curator's order and projects every one", async () => {
    // Deliberately anti-title order, as the server orders by `position,
    // artworkId`; sorting here would destroy the Selection's content.
    const { transport } = readyTransport({}, [
      artworkWire({
        id: PUBLIC_ARTWORK_ID_2,
        title: "Zeta",
        notes: "MARKER-NOTES",
      }),
      artworkWire({
        id: PUBLIC_ARTWORK_ID,
        title: "Alpha",
        currentValue: "MARKER-VALUE",
      }),
    ]);

    const state = await loadSelection(transport, PUBLIC_SELECTION_ID);

    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.value.artworks.map((work) => work.title)).toEqual([
      "Zeta",
      "Alpha",
    ]);
    expect(JSON.stringify(state.value)).not.toContain("MARKER-");
  });

  it("is ready for a private Selection a member can read, without an isPublic gate", async () => {
    // This is the API's answer to a member of the source Catalogue: a document,
    // not a refusal. A loader that second-guessed it would hide a legitimate
    // preview.
    const { transport } = readyTransport({
      selection: {
        id: PUBLIC_SELECTION_ID,
        name: "Winter shortlist",
        isPublic: false,
      },
    });

    const state = await loadSelection(transport, PUBLIC_SELECTION_ID);

    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.value.selection.selection.isPublic).toBe(false);
  });

  it("folds a visitor's private Selection, which the API hides as 404, to notFound", async () => {
    // The contract correction: a private Selection is not a 403 for a visitor.
    // The API answers the same not-found a deleted one gets, so the page must
    // not invent a private state or a 403.
    const { transport, calls } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(404, "not-found", "No such selection.");
      }
      throw new Error(`a hidden Selection must not read ${path}`);
    });

    const state = await loadSelection(transport, PUBLIC_SELECTION_ID);

    expect(state).toEqual({ status: "notFound" });
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("names a locked Selection and never reads behind the lock", async () => {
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

    const state = await loadSelection(transport, PUBLIC_SELECTION_ID);

    expect(state).toEqual({
      status: "locked",
      selectionName: "Winter shortlist",
    });
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("reports a read failure that is not a refusal as error", async () => {
    const { transport } = recordingTransport(() => {
      throw new TypeError("fetch failed");
    });

    expect(await loadSelection(transport, PUBLIC_SELECTION_ID)).toEqual({
      status: "error",
    });
  });
});

describe("selectionLoader", () => {
  it("answers an empty address as invalid without touching the transport", async () => {
    const { transport, calls } = recordingTransport(() => {
      throw new Error("an empty address must not read");
    });

    const result = await selectionLoader({
      request: new Request("https://arcula.test/selection/"),
      params: { selectionId: "" },
      context: { transport },
    });

    expect(result.init?.status).toBe(404);
    expect(result.data).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("reads through the injected transport and wraps ready in a 200", async () => {
    const { transport } = readyTransport();

    const result = await selectionLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: { selectionId: `winter-shortlist-${PUBLIC_SELECTION_ID}` },
      context: { transport },
    });

    expect(result.init?.status).toBe(200);
    expect(result.data).toMatchObject({
      status: "ready",
      value: {
        selection: { selection: { name: "Winter shortlist" } },
      },
    });
  });

  it("answers a locked Selection with 403", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(403, "password-required", "protected", {
        selectionName: "Winter shortlist",
      }),
    );

    const result = await selectionLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: { selectionId: PUBLIC_SELECTION_ID },
      context: { transport },
    });

    expect(result.init?.status).toBe(403);
    expect(result.data).toEqual({
      status: "locked",
      selectionName: "Winter shortlist",
    });
  });

  it("answers a hidden Selection with 404", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(404, "not-found", "No such selection."),
    );

    const result = await selectionLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: { selectionId: PUBLIC_SELECTION_ID },
      context: { transport },
    });

    expect(result.init?.status).toBe(404);
    expect(result.data).toEqual({ status: "notFound" });
  });
});

/** The Selection read first, then the one work it curates. */
const readyArtworkTransport = (
  selectionOverrides: Record<string, unknown> = {},
  artworkOverrides: Record<string, unknown> = {},
) =>
  recordingTransport((path) => {
    if (path === SELECTION_PATH) {
      return jsonResponse(selectionWire(selectionOverrides));
    }
    if (path === ARTWORK_PATH) {
      return jsonResponse(artworkWire(artworkOverrides));
    }
    throw new Error(`unexpected read: ${path}`);
  });

describe("loadSelectionArtwork", () => {
  it("reads the Selection first and the one work only once it is readable", async () => {
    const { transport, calls } = readyArtworkTransport();

    await loadSelectionArtwork(
      transport,
      PUBLIC_SELECTION_ID,
      PUBLIC_ARTWORK_ID,
    );

    // The single-work route, never the works list: nothing on this page needs a
    // neighbour, and the work read is gated by the Selection's answer.
    expect(calls.map((call) => call.path)).toEqual([
      SELECTION_PATH,
      ARTWORK_PATH,
    ]);
  });

  it("projects the work before it can enter the state", async () => {
    const { transport } = readyArtworkTransport(
      {},
      {
        notes: "MARKER-NOTES",
        provenance: "MARKER-PROVENANCE",
        condition: "MARKER-CONDITION",
        acquisitionPrice: "MARKER-ACQUISITION-PRICE",
        currentValue: "MARKER-CURRENT-VALUE",
      },
    );

    const state = await loadSelectionArtwork(
      transport,
      PUBLIC_SELECTION_ID,
      PUBLIC_ARTWORK_ID,
    );

    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.value.artwork.title).toBe("Bodegón");
    expect(JSON.stringify(state.value)).not.toContain("MARKER-");
  });

  it("folds a hidden Selection, which the API answers as 404, to notFound and reads no work", async () => {
    const { transport, calls } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return apiErrorResponse(404, "not-found", "No such selection.");
      }
      throw new Error(`a hidden Selection must not read ${path}`);
    });

    const state = await loadSelectionArtwork(
      transport,
      PUBLIC_SELECTION_ID,
      PUBLIC_ARTWORK_ID,
    );

    expect(state).toEqual({ status: "notFound" });
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("folds a work the Selection does not curate to the same notFound", async () => {
    const { transport } = recordingTransport((path) => {
      if (path === SELECTION_PATH) {
        return jsonResponse(selectionWire());
      }
      return apiErrorResponse(404, "not-found", "No such artwork.");
    });

    expect(
      await loadSelectionArtwork(
        transport,
        PUBLIC_SELECTION_ID,
        PUBLIC_ARTWORK_ID,
      ),
    ).toEqual({ status: "notFound" });
  });

  it("names a locked Selection and never reads behind the lock", async () => {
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

    const state = await loadSelectionArtwork(
      transport,
      PUBLIC_SELECTION_ID,
      PUBLIC_ARTWORK_ID,
    );

    expect(state).toEqual({
      status: "locked",
      selectionName: "Winter shortlist",
    });
    expect(calls.map((call) => call.path)).toEqual([SELECTION_PATH]);
  });

  it("reports a read failure that is not a refusal as error", async () => {
    const { transport } = recordingTransport(() => {
      throw new TypeError("fetch failed");
    });

    expect(
      await loadSelectionArtwork(
        transport,
        PUBLIC_SELECTION_ID,
        PUBLIC_ARTWORK_ID,
      ),
    ).toEqual({ status: "error" });
  });
});

describe("selectionArtworkLoader", () => {
  it.each([
    [{ selectionId: "", artworkId: PUBLIC_ARTWORK_ID }],
    [{ selectionId: PUBLIC_SELECTION_ID, artworkId: "" }],
  ])(
    "answers an unparseable address as invalid without touching the transport",
    async (params) => {
      const { transport, calls } = recordingTransport(() => {
        throw new Error("an invalid address must not read");
      });

      const result = await selectionArtworkLoader({
        request: new Request("https://arcula.test/selection/x"),
        params,
        context: { transport },
      });

      expect(result.init?.status).toBe(404);
      expect(result.data).toEqual({ status: "invalid" });
      expect(calls).toEqual([]);
    },
  );

  it("reads through the injected transport and wraps ready in a 200", async () => {
    const { transport } = readyArtworkTransport();

    const result = await selectionArtworkLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: {
        selectionId: `winter-shortlist-${PUBLIC_SELECTION_ID}`,
        artworkId: `bodeg-n-${PUBLIC_ARTWORK_ID}`,
      },
      context: { transport },
    });

    expect(result.init?.status).toBe(200);
    expect(result.data).toMatchObject({
      status: "ready",
      value: {
        selection: { selection: { name: "Winter shortlist" } },
        artwork: { title: "Bodegón" },
      },
    });
  });

  it("answers a locked Selection with 403", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(403, "password-required", "protected", {
        selectionName: "Winter shortlist",
      }),
    );

    const result = await selectionArtworkLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: {
        selectionId: PUBLIC_SELECTION_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport },
    });

    expect(result.init?.status).toBe(403);
    expect(result.data).toEqual({
      status: "locked",
      selectionName: "Winter shortlist",
    });
  });

  it("answers a hidden Selection or an uncurated work with 404", async () => {
    const { transport } = recordingTransport(() =>
      apiErrorResponse(404, "not-found", "No such artwork."),
    );

    const result = await selectionArtworkLoader({
      request: new Request("https://arcula.test/selection/x"),
      params: {
        selectionId: PUBLIC_SELECTION_ID,
        artworkId: PUBLIC_ARTWORK_ID,
      },
      context: { transport },
    });

    expect(result.init?.status).toBe(404);
    expect(result.data).toEqual({ status: "notFound" });
  });
});
