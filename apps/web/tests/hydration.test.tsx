// @vitest-environment jsdom
//
// The other half of the render seam: take the document the server produced,
// seed the same inputs, hydrate it in jsdom and prove the browser agrees. The
// reads are faked at the transport boundary — the real services and public
// loaders run — while the session client and the profile read are answered as
// they are on the first client render.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "@/entry-server";
import { hydrateApp } from "@/hydrateApp";
import { devClientAssets } from "@/server/devHost";
import { APP_BOOTSTRAP_GLOBAL, type AppBootstrap } from "@/appBootstrap";
import { LANDING_METADATA } from "@/components/landing/content";
import type { Root } from "react-dom/client";
import {
  PUBLIC_ARTWORK_ID,
  PUBLIC_CATALOGUE_ID,
  PUBLIC_SELECTION_ID,
  artworkPageWire,
  artworkWire,
  catalogueWire,
  jsonResponse,
  recordingTransport,
  selectionWire,
  selectionWorksWire,
} from "./helpers/publicApi";

// embla measures real rects, which jsdom has none of; the skin's carousel is
// not what this suite is about, so it gets the shared stand-in.
vi.mock("@mantine/carousel", async () => {
  const { carouselMock } = await import("./helpers/carouselMock");
  return carouselMock();
});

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

interface SessionUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

// The client's own read stays pending, exactly as it is on the server and on
// the first client render. The provider must use the seed until it settles.
vi.mock("@/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: null, isPending: true }),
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

const ORIGIN = "https://arcula.test";
const SESSION: SessionUser = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};
const BOOTSTRAP: AppBootstrap = {
  origin: ORIGIN,
  session: SESSION,
  assets: {
    scripts: ["/assets/entry-client-abc123.js"],
    styles: ["/assets/entry-client-abc123.css"],
  },
};

let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  cleanup();
  delete (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL];
  document.documentElement.innerHTML = "";
  window.history.replaceState({}, "", "/");
});

const installDocument = (html: string): void => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.innerHTML = parsed.documentElement.innerHTML;
  for (const attribute of parsed.documentElement.attributes) {
    document.documentElement.setAttribute(attribute.name, attribute.value);
  }
};

describe("hydrating the server document", () => {
  it("matches the server with no recoverable errors and one title", async () => {
    const rendered = await render({
      url: "/",
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: BOOTSTRAP.assets,
      transport: () => Promise.reject(new Error("no loader reads yet")),
    });
    expect(rendered.html).not.toBeNull();
    // React's server renderer promotes images into `<link rel="preload">`
    // nodes in `<head>`, but its client renderer never renders them. Because
    // the whole document is the hydration root, those nodes would make the
    // page regenerate on the client; the render seam strips them.
    expect(rendered.html).not.toMatch(/rel="preload"[^>]*as="image"/);

    installDocument(rendered.html!);
    // The inline script is the page's own copy of the inputs; a parsed
    // document's scripts do not execute, so seed the global from it.
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    const bootstrap = JSON.parse(embedded!) as AppBootstrap;
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      bootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    // Mantine's transitions update after the async window and jsdom's act
    // environment reports those as act warnings; they are not hydration
    // errors. Nothing may report a mismatch or a render error.
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(document.title).toBe(LANDING_METADATA.title);
    expect(
      document.head
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toBe(LANDING_METADATA.description);
    expect(
      document.head
        .querySelector('meta[property="og:url"]')
        ?.getAttribute("content"),
    ).toBe(`${ORIGIN}/`);

    // The first paint uses the seed, not the pending client read.
    expect(document.body.textContent).toContain("Owner");

    const seeded = (window as unknown as Record<string, unknown>)[
      APP_BOOTSTRAP_GLOBAL
    ] as AppBootstrap;
    expect(seeded.origin).toBe(ORIGIN);
    expect(seeded.session).toEqual(SESSION);
    expect(seeded.router).toBeDefined();

    consoleError.mockRestore();
  });

  it("hydrates the Vite dev document with its dev client and refresh preamble", async () => {
    const rendered = await render({
      url: "/",
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: devClientAssets,
      transport: () => Promise.reject(new Error("no loader reads yet")),
    });
    expect(rendered.html).not.toBeNull();
    // The dev host's own assets: the Vite client and the app stylesheet it
    // links before the client entry, plus the refresh preamble in `Html`.
    expect(rendered.html).toContain("/@vite/client");
    expect(rendered.html).toContain("/src/app.css?direct");

    installDocument(rendered.html!);
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      JSON.parse(embedded!) as AppBootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(
      document.querySelector('script[src="/@vite/client"]'),
    ).not.toBeNull();

    consoleError.mockRestore();
  });

  it("hydrates a server-rendered Catalogue with its head and works intact", async () => {
    const address = `/catalogue/flores-solares-${PUBLIC_CATALOGUE_ID}`;
    window.history.pushState({}, "", address);
    const cataloguePath = `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`;
    const { transport } = recordingTransport((path) => {
      if (path === cataloguePath) {
        return jsonResponse(
          catalogueWire({ description: "A handful of sunscapes." }),
        );
      }
      return jsonResponse(artworkPageWire([artworkWire()]));
    });
    const rendered = await render({
      url: address,
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: BOOTSTRAP.assets,
      transport,
    });
    expect(rendered.html).not.toBeNull();

    installDocument(rendered.html!);
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      JSON.parse(embedded!) as AppBootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(document.title).toBe("Flores Solares — Árcula");
    expect(
      document.head
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toBe("A handful of sunscapes.");
    expect(
      document.head
        .querySelector('meta[property="og:url"]')
        ?.getAttribute("content"),
    ).toBe(`${ORIGIN}${address}`);
    expect(document.body.textContent).toContain("Bodegón");

    consoleError.mockRestore();
  });

  it("hydrates a server-rendered Selection with its head and works intact", async () => {
    const address = `/selection/winter-shortlist-${PUBLIC_SELECTION_ID}`;
    window.history.pushState({}, "", address);
    const selectionPath = `/api/v1/selections/${PUBLIC_SELECTION_ID}`;
    const { transport } = recordingTransport((path) => {
      if (path === selectionPath) {
        return jsonResponse(selectionWire());
      }
      return jsonResponse(selectionWorksWire([artworkWire()]));
    });
    const rendered = await render({
      url: address,
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: BOOTSTRAP.assets,
      transport,
    });
    expect(rendered.html).not.toBeNull();

    installDocument(rendered.html!);
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      JSON.parse(embedded!) as AppBootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(document.title).toBe("Winter shortlist — Flores Solares — Árcula");
    expect(
      document.head
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toBe("Twelve works for the fair.");
    expect(
      document.head
        .querySelector('meta[property="og:url"]')
        ?.getAttribute("content"),
    ).toBe(`${ORIGIN}${address}`);
    expect(document.body.textContent).toContain("Bodegón");

    consoleError.mockRestore();
  });

  it("hydrates a server-rendered Artwork with its title, article tags and canonical URL intact", async () => {
    const address = `/catalogue/flores-solares-${PUBLIC_CATALOGUE_ID}/artwork/bodeg-n-${PUBLIC_ARTWORK_ID}`;
    window.history.pushState({}, "", address);
    const cataloguePath = `/api/v1/catalogues/${PUBLIC_CATALOGUE_ID}`;
    const artworkPath = `${cataloguePath}/artworks/${PUBLIC_ARTWORK_ID}`;
    const { transport } = recordingTransport((path) => {
      if (path === cataloguePath) {
        return jsonResponse(catalogueWire());
      }
      if (path === artworkPath) {
        return jsonResponse(
          artworkWire({
            // A work with a photo is the case the skin's mount gate sees:
            // the server has no IntersectionObserver and mounts it, so the
            // client's first render must mount it too.
            photos: [
              {
                id: "photo-1",
                order: 0,
                name: "equipamiento.jpg",
                size: 100,
                contentType: "image/jpeg",
                width: 10,
                height: 10,
                original: {
                  url: "/api/v1/media?key=artworks%2Fphoto-1",
                  size: 100,
                  contentType: "image/jpeg",
                },
                variants: [],
              },
            ],
          }),
        );
      }
      throw new Error(`unexpected read: ${path}`);
    });
    const rendered = await render({
      url: address,
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: BOOTSTRAP.assets,
      transport,
    });
    expect(rendered.html).not.toBeNull();

    installDocument(rendered.html!);
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      JSON.parse(embedded!) as AppBootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(document.title).toBe("Bodegón — Flores Solares — Árcula");
    expect(
      document.head
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toBe("Bodegón by María López — from the catalogue Flores Solares.");
    expect(
      document.head
        .querySelector('meta[property="og:url"]')
        ?.getAttribute("content"),
    ).toBe(`${ORIGIN}${address}`);
    expect(
      document.head
        .querySelector('meta[property="og:type"]')
        ?.getAttribute("content"),
    ).toBe("article");
    expect(document.body.textContent).toContain("Bodegón");

    consoleError.mockRestore();
  });

  it("hydrates a server-rendered Selection Artwork with its title, article tags and canonical URL intact", async () => {
    const address = `/selection/winter-shortlist-${PUBLIC_SELECTION_ID}/artwork/bodeg-n-${PUBLIC_ARTWORK_ID}`;
    window.history.pushState({}, "", address);
    const selectionPath = `/api/v1/selections/${PUBLIC_SELECTION_ID}`;
    const artworkPath = `${selectionPath}/artworks/${PUBLIC_ARTWORK_ID}`;
    const { transport } = recordingTransport((path) => {
      if (path === selectionPath) {
        return jsonResponse(selectionWire());
      }
      if (path === artworkPath) {
        return jsonResponse(artworkWire());
      }
      throw new Error(`unexpected read: ${path}`);
    });
    const rendered = await render({
      url: address,
      cookies: "",
      session: SESSION,
      origin: ORIGIN,
      assets: BOOTSTRAP.assets,
      transport,
    });
    expect(rendered.html).not.toBeNull();

    installDocument(rendered.html!);
    const embedded = rendered.html!.match(
      /<script data-arcula-bootstrap="true">window\.__ARCULA__=([\s\S]*?);<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    (window as unknown as Record<string, unknown>)[APP_BOOTSTRAP_GLOBAL] =
      JSON.parse(embedded!) as AppBootstrap;

    const recoverable: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    root = hydrateApp({
      onRecoverableError: (error) => recoverable.push(error),
    });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(recoverable).toEqual([]);
    const renderErrors = consoleError.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && !message.includes("not wrapped in act"),
    );
    expect(renderErrors).toEqual([]);
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(document.title).toBe("Bodegón — Winter shortlist — Árcula");
    expect(
      document.head
        .querySelector('meta[name="description"]')
        ?.getAttribute("content"),
    ).toBe("Bodegón by María López — from the selection Winter shortlist.");
    expect(
      document.head
        .querySelector('meta[property="og:url"]')
        ?.getAttribute("content"),
    ).toBe(`${ORIGIN}${address}`);
    expect(
      document.head
        .querySelector('meta[property="og:type"]')
        ?.getAttribute("content"),
    ).toBe("article");
    expect(document.body.textContent).toContain("Bodegón");

    consoleError.mockRestore();
  });
});
