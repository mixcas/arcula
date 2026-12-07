/**
 * Static app serving: the same process that serves /api/v1 and /api/auth also
 * serves the built page, so a deploy is one artifact behind one origin — no
 * second hosting stack.
 *
 * Path logic, in order:
 *  1. /api (and everything under it) is never a page — the guard below keeps
 *     that true even if a future route refactor reorders the mounts.
 *  2. /.well-known (and everything under it) is OAuth discovery, never a page:
 *     it must answer metadata or a 404, not HTML. The client build's manifest
 *     is reserved for the same reason: the server reads it, the browser does
 *     not download it.
 *  3. A file that exists in the dist tree is served, containment-checked: the
 *     resolved path must stay inside the dist root, so a traversal path is a
 *     404, never a read and never a page. A missing address that names a file
 *     is a 404 too: only a page address reaches the renderer.
 *  4. Anything else is a page address (/catalogue/x, /reset-password/<token>):
 *     the web server entry renders the whole document. The entry is imported
 *     on the first page request, so API-only traffic never loads React.
 *
 * With no dist tree at all (a dev checkout before the first build) the
 * middleware is inert and hands the request back to Hono's 404 — Vite remains
 * the page origin in dev, and there is no env-var branching. A dist tree that
 * exists but cannot render (a missing manifest or server entry) is a broken
 * deploy, and answers the brand error page rather than an empty document.
 *
 * The cache headers are the load-bearing part of a single-origin deploy:
 * rendered pages are per-response and never shared-cached (the header shows
 * the member's session and a grant changes the body), hashed assets are
 * immutable, everything else is short-lived.
 *
 * Runtime-agnostic on purpose: node:fs/path/url only, so the same file runs
 * under Bun (local dev, `bun run start`) and Node (the Lambda package).
 * `WEB_DIST` is the one knob: the container and the Lambda set it explicitly;
 * the default is the repo layout (this file lives in apps/api/src, the dist in
 * apps/web/dist). The server artifact is always staged beside the dist tree
 * (`web/server` next to `web/dist`), so its root is derived from the one knob
 * rather than configured a second time.
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Context, Next } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { PRODUCT_NAME } from "@arcula/shared";
import { clientOrigin } from "./env";
import { resolveSessionHeaders, type SessionUser } from "./session";

const DEFAULT_DIST = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../web/dist",
);

interface ClientAssets {
  scripts: string[];
  styles: string[];
}

interface CoreSessionUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

interface RenderPageInput {
  url: string;
  cookies: string;
  session: CoreSessionUser | null;
  origin: string;
  assets: ClientAssets;
  transport: ApiTransport;
}

interface RenderResult {
  html: string | null;
  status: number;
  headers: Record<string, string | string[]>;
}

type ApiTransport = (path: string, init?: RequestInit) => Promise<Response>;

interface RenderModule {
  render(input: RenderPageInput): Promise<RenderResult>;
}

/** The Hono app's own fetch, passed in so this module never imports `app`. */
export type SpaApiFetch = (request: Request) => Response | Promise<Response>;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  // The Catalogue PDF's brand statics. Without this the file is served as
  // application/octet-stream, not a font.
  ".ttf": "font/ttf",
};

/**
 * The one page React does not render. It stays self-contained — no React, no
 * stylesheet, no font, no script — so a failure in any of those cannot also
 * break the failure answer. The renderer's own error page covers a throw
 * inside React; this one covers the entry failing to import or the host's
 * inputs failing before React is reached. The two copies are deliberate (the
 * web package cannot import the API's), so their content and header are kept
 * in step by this comment: both answer the brand title, "This page could not
 * be rendered." and `private, no-cache` (the page contract).
 */
const ERROR_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${PRODUCT_NAME}</title>
    <style>
      :root { color-scheme: light; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 2rem;
        background: #f6f3ee;
        color: #1d1b18;
        font-family: "Helvetica Neue", Arial, sans-serif;
        line-height: 1.5;
      }
      main { max-width: 34rem; }
      h1 {
        margin: 0 0 0.75rem;
        font-size: 1.5rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      p { margin: 0 0 1rem; }
      a { color: inherit; }
    </style>
  </head>
  <body>
    <main>
      <h1>${PRODUCT_NAME}</h1>
      <p>This page could not be rendered.</p>
      <p>The problem is on our side, not yours. Try again in a moment.</p>
      <p><a href="/">Go to the home page</a></p>
    </main>
  </body>
</html>
`;

const ERROR_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-cache",
} as const;

function distRoot(): string {
  return process.env.WEB_DIST || DEFAULT_DIST;
}

/**
 * The server artifact is always staged beside the dist tree (`web/server` next
 * to `web/dist`). Deriving it from the one knob keeps `WEB_DIST` the only
 * call-time configuration and prevents the two paths from disagreeing.
 */
function serverRoot(root: string): string {
  return join(dirname(root), "server");
}

function cacheControl(path: string): string {
  // Only the hashed build output may be cached indefinitely; everything else
  // is short-lived. The build emits no `index.html`, so there is no special
  // case for one.
  if (path.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

/**
 * The paths the app must never answer.
 *
 * `/api` is the API's own namespace, and `/.well-known` is OAuth discovery's:
 * both must reach the mounts above this middleware, or 404 — never a document,
 * which a client would parse as a page. `/.vite` holds the client manifest the
 * host reads: it is a build input, not a document, and must not be served. One
 * predicate so the rule reads as one rule.
 */
export const isReservedPath = (path: string): boolean =>
  path === "/api" ||
  path.startsWith("/api/") ||
  path === "/.well-known" ||
  path.startsWith("/.well-known/") ||
  path === "/.vite" ||
  path.startsWith("/.vite/");

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

interface ManifestEntry {
  file?: string;
  css?: string[];
  isEntry?: boolean;
}

/**
 * The client entry's URLs, read from Vite's manifest. One build, one manifest:
 * the server must render the same hashed script the browser will hydrate.
 */
let assetCache: { path: string; assets: ClientAssets } | undefined;

async function clientAssets(root: string): Promise<ClientAssets> {
  const manifestPath = join(root, ".vite", "manifest.json");
  if (assetCache?.path === manifestPath) return assetCache.assets;

  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
    string,
    ManifestEntry
  >;
  const entry = Object.values(manifest).find((item) => item.isEntry === true);
  if (!entry?.file) {
    throw new Error(`the client manifest names no entry: ${manifestPath}`);
  }

  const assets = {
    scripts: [`/${entry.file}`],
    styles: (entry.css ?? []).map((file) => `/${file}`),
  };
  assetCache = { path: manifestPath, assets };
  return assets;
}

/**
 * The server entry is a lazy import, memoised by path.
 *
 * It is inside the page branch, never at module scope: `/api/health` must not
 * pay for React. A computed file URL is also why the Lambda bundle can leave
 * the import alone — the artifact is read at runtime, not inlined.
 */
let rendererCache: { path: string; module: Promise<RenderModule> } | undefined;

function loadRenderer(root: string): Promise<RenderModule> {
  const entryPath = join(serverRoot(root), "entry-server.js");
  if (rendererCache?.path !== entryPath) {
    rendererCache = {
      path: entryPath,
      module: import(pathToFileURL(entryPath).href) as Promise<RenderModule>,
    };
  }
  return rendererCache.module;
}

/**
 * The in-process read transport.
 *
 * Loaders call the same Hono app the page request arrived at, with the
 * request's cookies and headers, so the access module and Access grants remain
 * the only access implementation. It refuses a non-API address, and the app's
 * own reserved-path rule means a read can never fall back into this middleware.
 */
const createTransport =
  (incoming: Request, apiFetch: SpaApiFetch): ApiTransport =>
  async (path, init = {}) => {
    const url = new URL(path, "http://arcula.internal");
    if (!isReservedPath(url.pathname)) {
      throw new Error(`the page transport is API-only: ${url.pathname}`);
    }

    const headers = new Headers(incoming.headers);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    // The page's own host is not the API request's: leaving it would make the
    // canonical-host middleware redirect a same-origin read.
    headers.delete("host");
    headers.delete("x-forwarded-host");

    return apiFetch(new Request(url, { ...init, headers }));
  };

const coreUser = (user: SessionUser | null): CoreSessionUser | null =>
  user === null
    ? null
    : {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        name: user.name,
      };

/**
 * Build the static middleware around the app's fetch.
 *
 * The fetch is injected because `app.ts` mounts this middleware on itself;
 * importing `app` here would make the two modules import each other.
 */
export const createSpaMiddleware =
  (apiFetch: SpaApiFetch) =>
  async (c: Context, next: Next): Promise<Response | void> => {
    const path = c.req.path;

    // The API and OAuth discovery are never the app, regardless of mount order
    // above. The mounts answer them; a path neither claims is Hono's 404.
    if (isReservedPath(path)) {
      await next();
      return;
    }

    const root = distRoot();
    // No build in this checkout (Vite is the page origin in dev): stay inert,
    // exactly as before, rather than answering a broken-deploy page.
    if (!(await isDirectory(root))) {
      await next();
      return;
    }

    // A normalized relative path that starts outside the root is a bad path,
    // not a route: 404. (Percent-encoded forms arrive with the encoding intact,
    // so `..` here also catches `..%2f…`.)
    const rel = normalize(path).replace(/^[\\/]+/, "");
    if (rel === ".." || rel.startsWith("..")) {
      return c.notFound();
    }

    if (rel !== "") {
      const file = resolve(root, rel);
      // The containment check is what makes the refusal total: anything that
      // resolved outside the root is never read.
      if (file.startsWith(root + sep)) {
        try {
          const data = await readFile(file); // directories throw EISDIR → fall through
          const type =
            CONTENT_TYPES[extname(file).toLowerCase()] ??
            "application/octet-stream";
          return c.body(new Uint8Array(data), 200, {
            "Content-Type": type,
            "Cache-Control": cacheControl(path),
          });
        } catch {
          // Not a servable file — a page address falls through; a missing file
          // address is refused below.
        }
      }

      // An address that names a file is never a page. Without this a missing
      // hashed asset would answer a document, which a script tag cannot use.
      if (extname(path) !== "") {
        return c.notFound();
      }
    }

    try {
      const [renderer, assets] = await Promise.all([
        loadRenderer(root),
        clientAssets(root),
      ]);
      const { resolved, setCookies } = await resolveSessionHeaders(
        c.req.raw.headers,
      );
      const url = new URL(c.req.url);

      const result = await renderer.render({
        url: `${url.pathname}${url.search}`,
        cookies: c.req.header("cookie") ?? "",
        session: coreUser(resolved?.user ?? null),
        origin: clientOrigin,
        assets,
        transport: createTransport(c.req.raw, apiFetch),
      });

      // A refreshed session cookie is part of this response; append each one
      // rather than collapsing them into a single Set-Cookie header.
      for (const cookie of setCookies) {
        c.header("Set-Cookie", cookie, { append: true });
      }

      const headers = {
        ...result.headers,
        // The header renders the member's session and an Access grant changes
        // the body, so no rendered page — or redirect — is shared-cached.
        "Cache-Control": "private, no-cache",
      };
      return result.html === null
        ? c.body(null, result.status as ContentfulStatusCode, headers)
        : c.body(result.html, result.status as ContentfulStatusCode, headers);
    } catch (error) {
      console.error("Page render failed:", error);
      return c.body(ERROR_PAGE, 500, ERROR_HEADERS);
    }
  };
