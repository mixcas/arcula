// @vitest-environment jsdom
//
// The page head at the route seam: the real route table, the real pages and
// the real metadata folds, with only the reads and the session answered. Each
// case asserts what a browser sees after the page settles — exactly one
// `<title>`, the description and Open Graph set where the contract allows
// them, and the canonical URL built from the configured origin rather than
// the address that was requested.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { routes } from "@/routes";
import { LANDING_METADATA } from "@/components/landing/content";
import { AppBootstrapProvider } from "@/appContext";
import type { AppBootstrap } from "@/appBootstrap";
import type { Artwork, Catalogue, SelectionPublicRead } from "@arcula/shared";
import { ApiRequestError } from "@/services/api";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

Object.defineProperty(window, "matchMedia", {
  writable: true,
  configurable: true,
  value: (query: string) => ({
    matches: query === "" || query === "(min-width: 36em)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

vi.mock("@mantine/carousel", async () => {
  const { carouselMock } = await import("./helpers/carouselMock");
  return carouselMock();
});

interface SessionUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

const session = vi.hoisted(() => ({
  data: null as { user: SessionUser } | null,
}));

vi.mock("@/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: session.data, isPending: false }),
    signOut: vi.fn(),
    signIn: { email: vi.fn() },
    signUp: { email: vi.fn() },
    requestPasswordReset: vi.fn(),
    resetPassword: vi.fn(),
    changePassword: vi.fn(),
  },
}));

vi.mock("@/services/meService", () => ({
  meService: { getMe: vi.fn(() => Promise.resolve(null)) },
}));

const getCatalogue = vi.fn<() => Promise<Catalogue | null>>();
const getUserCatalogues = vi.fn<() => Promise<Catalogue[]>>();
const getCatalogueArtworks = vi.fn<() => Promise<Artwork[]>>();
const getArtwork = vi.fn<() => Promise<Artwork | null>>();
const getPublicSelection = vi.fn<() => Promise<SelectionPublicRead | null>>();
const getWorks = vi.fn<() => Promise<Artwork[]>>();
const getSelectionArtwork = vi.fn<() => Promise<Artwork | null>>();

vi.mock("@/services/catalogueService", () => ({
  catalogueService: {
    getCatalogue: (...args: unknown[]) =>
      (getCatalogue as unknown as (...a: unknown[]) => unknown)(...args),
    getUserCatalogues: (...args: unknown[]) =>
      (getUserCatalogues as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

vi.mock("@/services/artworkService", () => ({
  artworkService: {
    getCatalogueArtworks: (...args: unknown[]) =>
      (getCatalogueArtworks as unknown as (...a: unknown[]) => unknown)(
        ...args,
      ),
    getArtwork: (...args: unknown[]) =>
      (getArtwork as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

vi.mock("@/services/selectionService", () => ({
  selectionService: {
    getPublicSelection: (...args: unknown[]) =>
      (getPublicSelection as unknown as (...a: unknown[]) => unknown)(...args),
    getWorks: (...args: unknown[]) =>
      (getWorks as unknown as (...a: unknown[]) => unknown)(...args),
    getArtwork: (...args: unknown[]) =>
      (getSelectionArtwork as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

vi.mock("@/services/invitationService", () => ({
  invitationService: {
    getPendingInvitations: vi.fn(() => Promise.resolve([])),
    declinePendingInvitation: vi.fn(),
  },
}));

const CATALOGUE_ID = "AAAAAAAAAAAAAAAAAAAA";
const ARTWORK_ID = "BBBBBBBBBBBBBBBBBBBB";
const SELECTION_ID = "SSSSSSSSSSSSSSSSSSSS";
const ORIGIN = "https://arcula.test";
const BOOTSTRAP: AppBootstrap = {
  origin: ORIGIN,
  session: null,
  assets: { scripts: [], styles: [] },
};

const catalogue = (overrides: Partial<Catalogue> = {}): Catalogue => ({
  id: CATALOGUE_ID,
  name: "Flores Solares",
  userId: "owner-1",
  isPublic: true,
  ...overrides,
});

const artwork = (overrides: Partial<Artwork> = {}): Artwork => ({
  id: ARTWORK_ID,
  userId: "owner-1",
  catalogueId: CATALOGUE_ID,
  title: "Estudio en rojo",
  artistName: "María López",
  status: "published",
  photos: [],
  documents: [],
  ...overrides,
});

const selectionRead = (): SelectionPublicRead => ({
  selection: {
    id: SELECTION_ID,
    name: "Winter shortlist",
    description: "Twelve works for the fair.",
    isPublic: true,
  },
  catalogueName: "Flores Solares",
  kind: "collection",
});

const renderAt = (address: string) => {
  const router = createMemoryRouter(routes, { initialEntries: [address] });
  return render(
    <AppBootstrapProvider value={BOOTSTRAP}>
      <MantineProvider>
        <RouterProvider router={router} />
      </MantineProvider>
    </AppBootstrapProvider>,
  );
};

const titles = () => Array.from(document.querySelectorAll("title"));

const metaContent = (selector: string): string | null =>
  document.head.querySelector(selector)?.getAttribute("content") ?? null;

const socialTags = () =>
  Array.from(
    document.head.querySelectorAll(
      'meta[name="description"], meta[property^="og:"]',
    ),
  );

beforeEach(() => {
  session.data = null;
  getCatalogue.mockReset();
  getUserCatalogues.mockReset();
  getCatalogueArtworks.mockReset();
  getArtwork.mockReset();
  getPublicSelection.mockReset();
  getWorks.mockReset();
  getSelectionArtwork.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the page head at the route seam", () => {
  it("renders the landing's complete title, description and Open Graph set", async () => {
    renderAt("/");

    await waitFor(() => expect(document.title).toBe(LANDING_METADATA.title));

    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[name="description"]')).toBe(
      LANDING_METADATA.description,
    );
    expect(metaContent('meta[property="og:title"]')).toBe(
      LANDING_METADATA.title,
    );
    expect(metaContent('meta[property="og:description"]')).toBe(
      LANDING_METADATA.description,
    );
    expect(metaContent('meta[property="og:url"]')).toBe(`${ORIGIN}/`);
    expect(metaContent('meta[property="og:type"]')).toBe("website");
    expect(socialTags()).toHaveLength(5);
  });

  it("names a ready Catalogue and publishes its canonical URL", async () => {
    getCatalogue.mockResolvedValue(
      catalogue({ description: "A handful of sunscapes." }),
    );
    getCatalogueArtworks.mockResolvedValue([artwork()]);

    // The requested address is only the id; the published URL is the slug.
    renderAt(`/catalogue/${CATALOGUE_ID}`);

    await waitFor(() => expect(document.title).toBe("Flores Solares — Árcula"));

    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[name="description"]')).toBe(
      "A handful of sunscapes.",
    );
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/catalogue/flores-solares-${CATALOGUE_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("website");
    expect(socialTags()).toHaveLength(5);
  });

  it("names an Artwork with its Catalogue and uses the article type", async () => {
    getCatalogue.mockResolvedValue(catalogue());
    getArtwork.mockResolvedValue(artwork());

    renderAt(`/catalogue/${CATALOGUE_ID}/artwork/${ARTWORK_ID}`);

    await waitFor(() =>
      expect(document.title).toBe("Estudio en rojo — Flores Solares — Árcula"),
    );

    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[name="description"]')).toBe(
      "Estudio en rojo by María López — from the catalogue Flores Solares.",
    );
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/catalogue/flores-solares-${CATALOGUE_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("article");
  });

  it("keeps the head current across a client navigation from a Catalogue to its Artwork", async () => {
    getCatalogue.mockResolvedValue(catalogue());
    getCatalogueArtworks.mockResolvedValue([artwork()]);
    getArtwork.mockResolvedValue(artwork());

    renderAt(`/catalogue/flores-solares-${CATALOGUE_ID}`);
    await waitFor(() => expect(document.title).toBe("Flores Solares — Árcula"));

    await userEvent.click(
      await screen.findByRole("link", { name: "Estudio en rojo" }),
    );

    await waitFor(() =>
      expect(document.title).toBe("Estudio en rojo — Flores Solares — Árcula"),
    );
    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/catalogue/flores-solares-${CATALOGUE_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("article");
  });

  it("names a ready Selection and its Catalogue", async () => {
    getPublicSelection.mockResolvedValue(selectionRead());
    getWorks.mockResolvedValue([]);

    renderAt(`/selection/${SELECTION_ID}`);

    await waitFor(() =>
      expect(document.title).toBe("Winter shortlist — Flores Solares — Árcula"),
    );

    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[name="description"]')).toBe(
      "Twelve works for the fair.",
    );
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/selection/winter-shortlist-${SELECTION_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("website");
  });

  it("names a Selection's Artwork with its Selection and uses the article type", async () => {
    getPublicSelection.mockResolvedValue(selectionRead());
    getSelectionArtwork.mockResolvedValue(artwork());

    // The requested address is only the ids; the published URL is the slugs.
    renderAt(`/selection/${SELECTION_ID}/artwork/${ARTWORK_ID}`);

    await waitFor(() =>
      expect(document.title).toBe(
        "Estudio en rojo — Winter shortlist — Árcula",
      ),
    );

    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[name="description"]')).toBe(
      "Estudio en rojo by María López — from the selection Winter shortlist.",
    );
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/selection/winter-shortlist-${SELECTION_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("article");
  });

  it("keeps the head current across a client navigation from a Selection to its Artwork", async () => {
    getPublicSelection.mockResolvedValue(selectionRead());
    getWorks.mockResolvedValue([artwork()]);
    getSelectionArtwork.mockResolvedValue(artwork());

    renderAt(`/selection/winter-shortlist-${SELECTION_ID}`);
    await waitFor(() =>
      expect(document.title).toBe("Winter shortlist — Flores Solares — Árcula"),
    );

    await userEvent.click(
      await screen.findByRole("link", { name: "Estudio en rojo" }),
    );

    await waitFor(() =>
      expect(document.title).toBe(
        "Estudio en rojo — Winter shortlist — Árcula",
      ),
    );
    expect(titles()).toHaveLength(1);
    expect(metaContent('meta[property="og:url"]')).toBe(
      `${ORIGIN}/selection/winter-shortlist-${SELECTION_ID}/artwork/estudio-en-rojo-${ARTWORK_ID}`,
    );
    expect(metaContent('meta[property="og:type"]')).toBe("article");
  });

  it("renders the brand, and no social tags, for a private Catalogue", async () => {
    getCatalogue.mockRejectedValue(
      new ApiRequestError(403, "forbidden", "denied"),
    );

    renderAt(`/catalogue/${CATALOGUE_ID}`);

    await waitFor(() => expect(document.title).toBe("Árcula"));

    expect(titles()).toHaveLength(1);
    expect(socialTags()).toHaveLength(0);
  });

  it("gives a manage page its static subject and no social tags", async () => {
    session.data = {
      user: {
        id: "u1",
        email: "owner@example.test",
        emailVerified: false,
        name: "Owner",
      },
    };
    getUserCatalogues.mockResolvedValue([]);

    renderAt("/manage");

    await waitFor(() => expect(document.title).toBe("My catalogues — Árcula"));

    expect(titles()).toHaveLength(1);
    expect(socialTags()).toHaveLength(0);
  });

  it("gives an auth page its own title and no social tags", async () => {
    renderAt("/login");

    await waitFor(() => expect(document.title).toBe("Log in — Árcula"));

    expect(titles()).toHaveLength(1);
    expect(socialTags()).toHaveLength(0);
  });
});
