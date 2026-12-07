/**
 * What the host hands the renderer, and what the browser reads back.
 *
 * The server renders a complete document, so the values the client cannot
 * derive from the markup alone — the configured origin, the session the host
 * already resolved, and the client asset URLs the server rendered — travel in
 * one object on `window`. It is written into the document by `Html` and read by
 * the client entry before hydration.
 *
 * The session is the core user only. Better Auth's session carries a token; it
 * is never copied here, never serialised into the page and never read back.
 */

/** The core fields a Better Auth session user contributes to the page. */
export interface CoreSessionUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

/** The client build's asset URLs, supplied by the host. */
export interface ClientAssets {
  scripts: string[];
  styles: string[];
  /**
   * Whether the page should carry Vite's development client and the React
   * Refresh preamble. The dev host sets it; the production manifest does not.
   * It is a host fact, not a build-mode guess, so a local production build
   * never ships the dev scripts.
   */
  devScripts?: boolean;
}

/**
 * A read transport for route loaders.
 *
 * The server host binds the request's cookies (and, on the Lambda, the
 * in-process Hono app) before handing it over; the browser's fallback is the
 * ordinary `fetch`. A loader therefore calls one function and never knows
 * which host answered.
 */
export type ApiTransport = (
  path: string,
  init?: RequestInit,
) => Promise<Response>;

/** The route data a page embeds so the browser can hydrate without re-reading. */
export interface RouterHydration {
  loaderData?: Record<string, unknown>;
  actionData?: unknown;
  errors?: Record<string, unknown> | null;
}

/** Everything the client needs that is not in the rendered markup. */
export interface AppBootstrap {
  origin: string;
  session: CoreSessionUser | null;
  assets: ClientAssets;
  router?: RouterHydration;
}

/** The global the host writes before the client module runs. */
export const APP_BOOTSTRAP_GLOBAL = "__ARCULA__";

/** The default origin the browser provider falls back to in tests. */
export const DEFAULT_PAGE_ORIGIN = "http://localhost:3000";

/**
 * Copy only the core user fields.
 *
 * This is the one place the session crosses the server/client boundary, so it
 * is also the one place a token could leak. A missing or malformed user is
 * anonymous rather than a broken page.
 */
export const coreSessionUser = (user: unknown): CoreSessionUser | null => {
  if (user === null || typeof user !== "object") return null;
  const candidate = user as Record<string, unknown>;
  if (typeof candidate.id !== "string" || candidate.id === "") return null;
  return {
    id: candidate.id,
    email: typeof candidate.email === "string" ? candidate.email : null,
    emailVerified: candidate.emailVerified === true,
    name: typeof candidate.name === "string" ? candidate.name : null,
  };
};

const isClientAssets = (value: unknown): value is ClientAssets => {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    Array.isArray(candidate.scripts) &&
    candidate.scripts.every((entry) => typeof entry === "string") &&
    Array.isArray(candidate.styles) &&
    candidate.styles.every((entry) => typeof entry === "string")
  );
};

/** The browser's copy of the host's inputs; `null` before the host writes it. */
export const readBrowserBootstrap = (): AppBootstrap | null => {
  if (typeof window === "undefined") return null;
  const raw = (window as unknown as Record<string, unknown>)[
    APP_BOOTSTRAP_GLOBAL
  ];
  if (raw === null || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.origin !== "string" || candidate.origin === "") {
    return null;
  }
  if (!isClientAssets(candidate.assets)) return null;
  return {
    origin: candidate.origin,
    session: coreSessionUser(candidate.session),
    assets: candidate.assets,
    ...(candidate.router !== undefined &&
    candidate.router !== null &&
    typeof candidate.router === "object"
      ? { router: candidate.router }
      : {}),
  };
};
