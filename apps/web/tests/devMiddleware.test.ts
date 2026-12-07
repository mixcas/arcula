// The development host seam: document addresses reach the renderer; API,
// OAuth-discovery, asset, HMR and public-file addresses do not. It drives the
// same middleware the Vite config installs, with a fake renderer, so the wiring
// is proven without starting Vite or the API.
import { describe, expect, it } from "vitest";

import {
  createSsrMiddleware,
  devClientAssets,
  isDocumentRequest,
  type DocumentRequest,
} from "@/server/devHost";
import type { RenderResult } from "@/entry-server";

interface Dispatched {
  rendered: DocumentRequest | null;
  next: boolean;
  status: number | null;
  headers: Record<string, string | string[]>;
  body: string | null;
}

const dispatch = async (
  method: string,
  url: string,
  result: RenderResult = {
    html: "<!doctype html><html></html>",
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  },
): Promise<Dispatched> => {
  const middleware = createSsrMiddleware({
    renderDocument(request) {
      state.rendered = request;
      return Promise.resolve(result);
    },
  });
  const state: Dispatched = {
    rendered: null,
    next: false,
    status: null,
    headers: {},
    body: null,
  };

  await new Promise<void>((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const req = {
      method,
      url,
      headers: { cookie: "session=abc" },
    };
    const res = {
      statusCode: 0,
      setHeader(name: string, value: string | string[]) {
        state.headers[name] = value;
      },
      end(body?: string) {
        state.status = this.statusCode;
        state.body = body ?? null;
        settle();
      },
    };

    middleware(req as never, res as never, () => {
      state.next = true;
      settle();
    });
  });

  return state;
};

describe("the dev document-request rule", () => {
  it.each([
    "/",
    "/catalogue/flores-solares-abc",
    "/catalogue/flores-solares-abc/artwork/estudio-en-rojo-def",
    "/manage/profile",
    "/login",
    "/invite/tok",
    "/catalogue/abc/pdf",
  ])("treats %s as a document", (url) => {
    expect(isDocumentRequest("GET", url)).toBe(true);
  });

  it.each([
    "/api",
    "/api/v1/catalogues",
    "/api/auth/get-session",
    "/.well-known/oauth-authorization-server",
    "/@vite/client",
    "/@react-refresh",
    "/src/entry-client.tsx",
    "/node_modules/.vite/deps/react.js",
    "/assets/entry-client-abc.js",
    "/favicon.svg",
    "/manifest.json",
    "/images/hermes-agent.svg",
  ])("leaves %s to Vite or the API", (url) => {
    expect(isDocumentRequest("GET", url)).toBe(false);
  });

  it("only renders GET and HEAD", () => {
    expect(isDocumentRequest("POST", "/")).toBe(false);
    expect(isDocumentRequest("PUT", "/catalogue/x")).toBe(false);
    expect(isDocumentRequest("HEAD", "/catalogue/x")).toBe(true);
  });

  it("links the app stylesheet in the dev document", () => {
    // Without this link the server-rendered first paint is unstyled until the
    // client entry runs; `?direct` is what makes Vite answer with CSS.
    expect(devClientAssets.styles).toEqual(["/src/app.css?direct"]);
    expect(devClientAssets.scripts).toEqual(["/src/entry-client.tsx"]);
    expect(devClientAssets.devScripts).toBe(true);
  });
});

describe("the dev host middleware", () => {
  it("renders a document address with the request's cookies", async () => {
    const dispatched = await dispatch("GET", "/catalogue/abc");

    expect(dispatched.next).toBe(false);
    expect(dispatched.rendered).toEqual({
      url: "/catalogue/abc",
      cookies: "session=abc",
      method: "GET",
    });
    expect(dispatched.status).toBe(200);
    expect(dispatched.body).toBe("<!doctype html><html></html>");
  });

  it("passes the renderer's status and headers through", async () => {
    const dispatched = await dispatch("GET", "/catalogue/private", {
      html: "<!doctype html><html>private</html>",
      status: 403,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-cache",
      },
    });

    expect(dispatched.status).toBe(403);
    expect(dispatched.headers["Cache-Control"]).toBe("private, no-cache");
  });

  it("sends a redirect with no body", async () => {
    const dispatched = await dispatch("GET", "/no-such-page", {
      html: null,
      status: 302,
      headers: { Location: "/" },
    });

    expect(dispatched.status).toBe(302);
    expect(dispatched.headers.Location).toBe("/");
    expect(dispatched.body).toBeNull();
  });

  it.each([
    "/api/v1/catalogues",
    "/.well-known/oauth-authorization-server",
    "/@vite/client",
    "/src/entry-client.tsx",
    "/assets/entry-client-abc.js",
    "/favicon.svg",
  ])("hands %s to the next middleware", async (url) => {
    const dispatched = await dispatch("GET", url);

    expect(dispatched.next).toBe(true);
    expect(dispatched.rendered).toBeNull();
  });
});
