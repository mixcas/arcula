// API integration: static SPA serving — the same process that serves
// /api/v1 and /api/auth serves the built app. The client build and the server
// entry are a throwaway fixture: document addresses reach the renderer, its
// status and headers pass through, hashed assets keep their immutable header,
// the API and OAuth discovery never become documents, and a failure answers the
// brand error page. The real renderer's output is the web suite's seam.
//
// Driven in-process with app.request() against the real app, exactly as the
// other API suites; the two artifacts are a fixture, so the suite is
// deterministic whether or not a real build exists on disk.

import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { session as sessionTable } from "@arcula/db";
import { PRODUCT_NAME } from "@arcula/shared";
import { closeDb, db } from "../src/db";
import { app } from "../src/app";
import { clientOrigin } from "../src/env";
import { isReservedPath } from "../src/spa";
import { freshUser, signUp } from "./helpers/api";
import {
  createSpaFixture,
  FIXTURE_JS,
  FIXTURE_MANIFEST,
  FIXTURE_PAGE_HTML,
  FIXTURE_SCRIPT,
  FIXTURE_STYLE,
  FIXTURE_TTF,
  type FixtureRenderer,
  type SpaFixture,
} from "./helpers/spaFixture";

const pageRenderer: FixtureRenderer = () => ({
  html: FIXTURE_PAGE_HTML,
  status: 200,
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-cache",
  },
});

let fixture: SpaFixture;

beforeAll(async () => {
  fixture = await createSpaFixture();
});

beforeEach(() => {
  fixture.setRenderer(pageRenderer);
});

afterAll(async () => {
  await fixture.cleanup();
  await closeDb();
});

describe("the served app", () => {
  it("renders the landing page through the lazily imported server entry", async () => {
    const res = await app.request("/");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FIXTURE_PAGE_HTML);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(fixture.calls()).toHaveLength(1);
  });

  it("renders a client route through the same entry", async () => {
    const res = await app.request(
      "/catalogue/flores-solares-cce9e196/artwork/art1",
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FIXTURE_PAGE_HTML);
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(fixture.calls()[0]?.url).toBe(
      "/catalogue/flores-solares-cce9e196/artwork/art1",
    );
  });

  it("passes the renderer's status and headers through", async () => {
    fixture.setRenderer(() => ({
      html: FIXTURE_PAGE_HTML,
      status: 403,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-cache",
        "X-Arcula-Page": "private",
      },
    }));

    const res = await app.request("/catalogue/private-one");

    expect(res.status).toBe(403);
    expect(res.headers.get("x-arcula-page")).toBe("private");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(await res.text()).toBe(FIXTURE_PAGE_HTML);
  });

  it("serves a renderer redirect with no body", async () => {
    fixture.setRenderer(() => ({
      html: null,
      status: 302,
      headers: { Location: "/" },
    }));

    const res = await app.request("/no-such-page");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(await res.text()).toBe("");
  });

  it("derives the client asset URLs from the build manifest", async () => {
    await app.request("/");

    expect(fixture.calls()[0]?.assets).toEqual({
      scripts: [FIXTURE_SCRIPT],
      styles: [FIXTURE_STYLE],
    });
  });

  it("passes the request cookies, configured origin and an in-process transport", async () => {
    fixture.setRenderer(async (input) => {
      const health = await input.transport("/api/health");
      const body = (await health.json()) as { status: string };
      return {
        html:
          "<!doctype html><html><body>transport:" +
          body.status +
          "</body></html>",
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      };
    });

    const res = await app.request("/", {
      headers: { cookie: "session=fixture-cookie" },
    });

    expect(await res.text()).toContain("transport:ok");
    const call = fixture.calls()[0];
    expect(call?.cookies).toBe("session=fixture-cookie");
    expect(call?.origin).toBe(clientOrigin);
  });

  it("seeds the session's core user and never the token", async () => {
    const user = await signUp("SpaSession");

    const res = await app.request("/", { headers: { cookie: user.cookies } });
    expect(res.status).toBe(200);

    const session = fixture.calls()[0]?.session;
    expect(typeof session?.id).toBe("string");
    expect(session?.email).toBe(user.email);
    expect(session?.emailVerified).toBe(false);
    expect(session?.name).toBe("SpaSession Test");
    expect(Object.keys(session ?? {}).sort()).toEqual([
      "email",
      "emailVerified",
      "id",
      "name",
    ]);
    expect(JSON.stringify(session)).not.toContain("token");
  });

  it("copies a refreshed session cookie onto the page response", async () => {
    const user = await freshUser("SpaRefresh");
    // Better Auth refreshes a session that is close to expiry while reading
    // it; the rotated cookie has to land on this page response or the next
    // request loses the session.
    await db
      .update(sessionTable)
      .set({ expiresAt: new Date(Date.now() + 30_000) })
      .where(eq(sessionTable.userId, user.userId));

    const res = await app.request("/", { headers: { cookie: user.cookies } });

    expect(res.status).toBe(200);
    expect(
      res.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith("better-auth.session_token=")),
    ).toBe(true);
  });
});

describe("the static files", () => {
  it("serves a hashed asset with its bytes, type, and the immutable header", async () => {
    const res = await app.request("/assets/entry-client-abc123.js");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FIXTURE_JS);
    expect(res.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(fixture.calls()).toHaveLength(0);
  });

  it("serves a root-level static with the short-lived header", async () => {
    const res = await app.request("/manifest.json");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FIXTURE_MANIFEST);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(fixture.calls()).toHaveLength(0);
  });

  it("serves a brand font as font/ttf, not a document or octet-stream", async () => {
    const res = await app.request("/fonts/DarkerGrotesque-Regular.ttf");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FIXTURE_TTF);
    expect(res.headers.get("content-type")).toBe("font/ttf");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("answers an unknown extension with octet-stream", async () => {
    const res = await app.request("/assets/blob.bin");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("answers a missing file address with a 404, never a document", async () => {
    const res = await app.request("/assets/missing-abc.js");

    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe(FIXTURE_PAGE_HTML);
    expect(fixture.calls()).toHaveLength(0);
  });

  it("never serves the build manifest as a public file", async () => {
    const res = await app.request("/.vite/manifest.json");

    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe(FIXTURE_PAGE_HTML);
    expect(fixture.calls()).toHaveLength(0);
  });

  it("refuses a traversal path — a 404, never a document, never a read", async () => {
    // The URL keeps the encoding intact, so this is how an encoded
    // traversal arrives; a literal /../ is normalized away by the URL
    // itself before it could reach this layer.
    const res = await app.request("/..%2f..%2fetc%2fpasswd");

    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe(FIXTURE_PAGE_HTML);
    expect(fixture.calls()).toHaveLength(0);
  });
});

describe("the reserved paths", () => {
  it("leaves the API untouched: /api/health answers, /api/unknown is a 404", async () => {
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    // The page fallback must not swallow API misses: a wrong /api path
    // gets the API's 404, not a rendered document.
    const unknown = await app.request("/api/v1/definitely-not-a-route");
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toBe(FIXTURE_PAGE_HTML);
    expect(fixture.calls()).toHaveLength(0);
  });

  it("never answers OAuth discovery with a document", async () => {
    // The exact namespace root is the path the auth mount's `/.well-known/*`
    // wildcard does not cover: without the refusal in spa.ts it is a client
    // route and gets a document. A client parsing HTML as metadata fails here.
    const namespace = await app.request("/.well-known");
    expect(namespace.status).toBe(404);
    expect(await namespace.text()).not.toBe(FIXTURE_PAGE_HTML);

    // A path the auth handler itself misses is a 404 too, never a document.
    const unknown = await app.request("/.well-known/not-a-document");
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toBe(FIXTURE_PAGE_HTML);

    // And the real document is the handler's JSON, not the fixture.
    const document = await app.request("/.well-known/oauth-protected-resource");
    expect(document.status).toBe(200);
    expect(document.headers.get("content-type")).toContain("application/json");
    expect(await document.text()).not.toBe(FIXTURE_PAGE_HTML);

    expect(fixture.calls()).toHaveLength(0);
  });

  it("keeps the API, OAuth discovery and the build manifest out of the SPA", () => {
    // The rule the middleware asks before it looks for a file or a page:
    // these must reach the mounts above it or 404.
    for (const path of [
      "/api",
      "/api/mcp",
      "/.well-known",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/api/mcp",
      "/.vite",
      "/.vite/manifest.json",
    ]) {
      expect(isReservedPath(path), path).toBe(true);
    }
    // A near-miss is an ordinary page address, not a refusal.
    for (const path of ["/apiary", "/.well-knownish", "/catalogue/one"]) {
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});

describe("a page that cannot be rendered", () => {
  const expectErrorPage = async (res: Response) => {
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const body = await res.text();
    expect(body).toContain(`<title>${PRODUCT_NAME}</title>`);
    expect(body).toContain("could not be rendered");
    expect(body).not.toContain("fixture failure");
  };

  it("answers the brand error page when the render throws", async () => {
    fixture.setRenderer(() => {
      throw new Error("fixture failure");
    });

    await expectErrorPage(await app.request("/"));
  });

  it("answers the brand error page when the server entry is missing", async () => {
    // The server root is derived from the dist tree's sibling, so a dist tree
    // with no server beside it is the broken deploy.
    const broken = join(fixture.root, "without-server", "dist");
    await mkdir(broken, { recursive: true });
    process.env.WEB_DIST = broken;
    try {
      await expectErrorPage(await app.request("/"));
    } finally {
      process.env.WEB_DIST = fixture.distDir;
    }
  });

  it("answers the brand error page when the client manifest is missing", async () => {
    const broken = join(fixture.root, "dist-without-manifest");
    await mkdir(broken, { recursive: true });
    process.env.WEB_DIST = broken;
    try {
      await expectErrorPage(await app.request("/"));
    } finally {
      process.env.WEB_DIST = fixture.distDir;
    }
  });
});

describe("the lazy server entry", () => {
  it("is not imported by an API-only request", async () => {
    const cold = await fixture.freshServer();
    process.env.WEB_DIST = cold.distDir;
    try {
      const health = await app.request("/api/health");
      expect(health.status).toBe(200);

      // A reserved address the API does not claim still reaches this
      // middleware's reserved branch. Neither request may import the entry.
      const miss = await app.request("/api/v1/definitely-not-a-route");
      expect(miss.status).toBe(404);

      // The entry writes this marker when it loads. An API-only cold start
      // must leave it absent.
      await expect(
        access(join(cold.serverDir, "loaded.txt")),
      ).rejects.toThrow();
    } finally {
      process.env.WEB_DIST = fixture.distDir;
    }
  });
});

describe("with nothing dev-only configured", () => {
  it("answers a page with no noindex header", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("does not treat robots.txt as a page", async () => {
    const res = await app.request("/robots.txt");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe(FIXTURE_PAGE_HTML);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});

describe("with no dist tree", () => {
  it("is inert: / is a plain 404 and the API is unaffected", async () => {
    process.env.WEB_DIST = join(fixture.root, "does-not-exist");
    try {
      const res = await app.request("/");
      expect(res.status).toBe(404);
      expect(await res.text()).not.toBe(FIXTURE_PAGE_HTML);
      expect(fixture.calls()).toHaveLength(0);

      const health = await app.request("/api/health");
      expect(health.status).toBe(200);
    } finally {
      process.env.WEB_DIST = fixture.distDir;
    }
  });
});
