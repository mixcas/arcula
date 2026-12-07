import type { Connect } from "vite";

import {
  coreSessionUser,
  type ApiTransport,
  type ClientAssets,
  type CoreSessionUser,
} from "../appBootstrap";
import type { RenderResult } from "../entry-server";

/**
 * What the dev host renders into the page.
 *
 * The server-rendered first paint needs the app stylesheet as a `<link>`: the
 * client entry imports it for the production build and its manifest, but in
 * dev that CSS would otherwise arrive only after the script runs and the page
 * would flash unstyled. `?direct` makes Vite answer with the CSS itself rather
 * than the JS module that injects it.
 */
export const devClientAssets: ClientAssets = {
  scripts: ["/src/entry-client.tsx"],
  styles: ["/src/app.css?direct"],
  devScripts: true,
};

/**
 * The document-request rule.
 *
 * The middleware runs after Vite's own static, transform and proxy layers, so
 * a real asset never reaches it. These guards still have to keep a *missing*
 * asset or an API address from being answered with a document: only a page
 * address is ours, and an address with a file extension is not one.
 */
export const isDocumentRequest = (
  method: string | undefined,
  url: string | undefined,
): boolean => {
  if (method !== "GET" && method !== "HEAD") return false;
  if (url === undefined || !url.startsWith("/")) return false;

  const path = url.split("?")[0] ?? "/";
  if (
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/.well-known" ||
    path.startsWith("/.well-known/") ||
    path.startsWith("/@") ||
    path.startsWith("/src/") ||
    path.startsWith("/node_modules/") ||
    path.startsWith("/__")
  ) {
    return false;
  }

  const lastSegment = path.slice(path.lastIndexOf("/") + 1);
  return !/\.[a-zA-Z0-9]+$/.test(lastSegment);
};

export interface DocumentRequest {
  url: string;
  cookies: string;
  method: string;
}

/** What the Vite host supplies: a renderer that already resolved its reads. */
export interface SsrHost {
  renderDocument(request: DocumentRequest): Promise<RenderResult>;
}

/**
 * The development host's middleware.
 *
 * It forwards only document requests to the same `entry-server` renderer the
 * Lambda calls. The API proxy, OAuth discovery, hashed assets, `/@vite/client`
 * and public files keep the answers Vite already gives them.
 */
export const createSsrMiddleware = (
  host: SsrHost,
): Connect.NextHandleFunction => {
  return (req, res, next) => {
    const url = req.url ?? "/";
    if (!isDocumentRequest(req.method, url)) {
      next();
      return;
    }

    void (async () => {
      try {
        const result = await host.renderDocument({
          url,
          cookies: req.headers.cookie ?? "",
          method: req.method ?? "GET",
        });
        res.statusCode = result.status;
        for (const [name, value] of Object.entries(result.headers)) {
          res.setHeader(name, value);
        }
        if (result.html === null || req.method === "HEAD") {
          res.end();
          return;
        }
        res.end(result.html);
      } catch (error) {
        next(error);
      }
    })();
  };
};

export interface DevSession {
  user: CoreSessionUser | null;
  setCookie: string[];
}

/**
 * Resolve the development session through the API's own Better Auth handler.
 *
 * The dev host has no in-process app, so it makes the same HTTP read a browser
 * would. A refused read is an anonymous page; a connection failure is logged
 * and also renders anonymously, so the page still opens while the API starts.
 */
export const resolveDevSession = async (
  apiTarget: string,
  cookies: string,
): Promise<DevSession> => {
  try {
    const response = await fetch(new URL("/api/auth/get-session", apiTarget), {
      headers: {
        accept: "application/json",
        ...(cookies === "" ? {} : { cookie: cookies }),
      },
    });
    if (!response.ok) {
      return { user: null, setCookie: [] };
    }
    const body = (await response.json()) as { user?: unknown } | null;
    const setCookie =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [];
    return { user: coreSessionUser(body?.user), setCookie };
  } catch (error) {
    console.warn("Could not resolve the session for the dev render:", error);
    return { user: null, setCookie: [] };
  }
};

/**
 * The development read transport: the API over HTTP, with this request's
 * cookies. Loaders call it exactly as the Lambda calls its in-process one.
 */
export const createHttpTransport = (
  apiTarget: string,
  cookies: string,
): ApiTransport => {
  return async (path, init) => {
    const headers = new Headers(init?.headers);
    if (cookies !== "") headers.set("cookie", cookies);
    return fetch(new URL(path, apiTarget), { ...init, headers });
  };
};
