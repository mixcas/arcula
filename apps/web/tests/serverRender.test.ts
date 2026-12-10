// The server renderer at its one seam: a real route table, a real React render,
// and only the host's inputs faked — a fixed origin, fixed client assets, a
// fixed session and a transport that answers nothing because the landing page
// has no loader. The assertions are the document a crawler receives, not React
// internals.
import { describe, expect, it } from "vitest";

import {
  render,
  type ApiTransport,
  type RenderPageInput,
} from "@/entry-server";
import { LANDING_METADATA } from "@/components/landing/content";
import { LANDING_HERO } from "@/components/landing/content";
import { PRODUCT_NAME } from "@arcula/shared";

const ORIGIN = "https://arcula.test";
const ASSETS = {
  scripts: ["/assets/entry-client-abc123.js"],
  styles: ["/assets/entry-client-abc123.css"],
};

/** The landing page has no loader; the transport must be accepted but unused. */
const unusedTransport: ApiTransport = () => {
  throw new Error("the landing page reached its loader transport");
};

const signedIn = {
  id: "user-1",
  email: "owner@example.test",
  emailVerified: true,
  name: "Owner",
};

const renderPage = (overrides: Partial<RenderPageInput> = {}) =>
  render({
    url: "/",
    cookies: "",
    session: null,
    origin: ORIGIN,
    assets: ASSETS,
    transport: unusedTransport,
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

describe("the server renderer's document", () => {
  it("answers a complete HTML document whose static head has one owner", async () => {
    const result = await renderPage();

    expect(result.status).toBe(200);
    expect(result.headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(result.html).toMatch(/^<!doctype html>/i);
    expect(result.html).toContain('<html lang="en"');
    expect(result.html).toContain('data-mantine-color-scheme="light"');
    expect(result.html).toContain("data-mantine-script");
    expect(result.html).toMatch(/<meta[^>]+charset="utf-8"/i);
    expect(result.html).toContain('name="viewport"');
    expect(result.html).toContain('rel="manifest" href="/manifest.json"');
    expect(result.html).toContain(
      'rel="preconnect" href="https://fonts.googleapis.com"',
    );
    expect(result.html).toContain("Darker+Grotesque");
    expect(result.html).toContain('rel="icon"');
    expect(result.html).toContain('name="theme-color"');
    expect(result.html).toContain("<noscript>");
    expect(result.html).toContain(ASSETS.scripts[0]);
    expect(result.html).toContain(ASSETS.styles[0]);
    // A deploy carries neither the dev client nor React's server-only image
    // preloads, which the client renderer never emits.
    expect(result.html).not.toContain("/@vite/client");
    expect(result.html).not.toMatch(/rel="preload"[^>]*as="image"/);
  });

  it("renders the landing page's content and its five head tags", async () => {
    const result = await renderPage();

    expect(result.html).toContain(LANDING_HERO.headline);
    expect(titles(result.html)).toEqual([LANDING_METADATA.title]);
    expect(metaContent(result.html, "description")).toBe(
      LANDING_METADATA.description,
    );
    expect(metaContent(result.html, "og:title")).toBe(LANDING_METADATA.title);
    expect(metaContent(result.html, "og:description")).toBe(
      LANDING_METADATA.description,
    );
    expect(metaContent(result.html, "og:url")).toBe(`${ORIGIN}/`);
    expect(metaContent(result.html, "og:type")).toBe("website");
    expect(
      result.html.match(/<meta (?:property|name)="(?:description|og:[^"]+)"/g),
    ).toHaveLength(5);
  });

  it("puts the signed-in member in the first response", async () => {
    const result = await renderPage({ session: signedIn });

    expect(result.html).toContain("Owner — account menu");
    expect(result.html).toContain('href="/manage"');
  });

  it("answers an anonymous request with the signed-out doors", async () => {
    const result = await renderPage();

    expect(result.html).not.toContain("Owner — account menu");
    expect(result.html).toContain("Log in");
    expect(result.html).toContain("Sign up");
  });

  it("never serialises the session token", async () => {
    const result = await renderPage({
      session: {
        ...signedIn,
        token: "SECRET-SESSION-TOKEN",
      } as typeof signedIn,
    });

    expect(result.html).not.toContain("SECRET-SESSION-TOKEN");
    expect(result.html).not.toContain("token");
  });

  it("renders the PDF viewers as their loading fallback with a fallback title", async () => {
    const cataloguePdf = await renderPage({ url: "/catalogue/c1/pdf" });
    const selectionPdf = await renderPage({ url: "/selection/s1/pdf" });

    expect(titles(cataloguePdf.html)).toEqual([
      `Catalogue PDF — ${PRODUCT_NAME}`,
    ]);
    expect(titles(selectionPdf.html)).toEqual([
      `Selection PDF — ${PRODUCT_NAME}`,
    ]);
    expect(cataloguePdf.html).toContain("data-arcula-pdf-fallback");
    expect(selectionPdf.html).toContain("data-arcula-pdf-fallback");

    // The fallback wears the viewer's own bar, so the first paint never shows
    // the manage nav's wordmark and account menu before the viewer's chunk
    // arrives. Each page's bar names its subject in the page's one heading.
    expect(cataloguePdf.html).toMatch(/<h1[^>]*>Catalogue PDF<\/h1>/);
    expect(selectionPdf.html).toMatch(/<h1[^>]*>Selection PDF<\/h1>/);
    for (const page of [cataloguePdf, selectionPdf]) {
      expect(page.html).not.toContain("Owner — account menu");
    }
  });

  it("redirects the catch-all address server-side", async () => {
    const result = await renderPage({ url: "/no-such-page" });

    expect(result.status).toBe(302);
    expect(result.html).toBeNull();
    expect(result.headers.Location).toBe("/");
  });

  it("answers the brand error page when the render itself throws", async () => {
    const exploding = Object.defineProperty({}, "id", {
      get() {
        throw new Error("the session could not be read");
      },
    }) as typeof signedIn;

    const result = await renderPage({ session: exploding });

    expect(result.status).toBe(500);
    expect(result.headers["Cache-Control"]).toBe("private, no-cache");
    expect(result.html).not.toBeNull();
    expect(result.html).toMatch(/^<!doctype html>/i);
    expect(result.html).toContain(`<title>${PRODUCT_NAME}</title>`);
    expect(result.html).toContain("could not be rendered");
    expect(result.html).not.toContain("the session could not be read");
  });
});
