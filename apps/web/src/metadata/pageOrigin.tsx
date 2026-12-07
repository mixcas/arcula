import React, { createContext, useContext, type ReactNode } from "react";

import { DEFAULT_PAGE_ORIGIN } from "../appBootstrap";

/**
 * The configured origin a page's canonical URL is built from.
 *
 * The host serialises `CLIENT_ORIGIN` into the document (ADR-0020) and the
 * browser passes it here; a page head never reads `window.location`. The
 * fallback exists for the test renderer and for an unconfigured local page, not
 * as a second source of production configuration.
 */
/** The global the host writes the configured origin into before hydration. */
export const PAGE_ORIGIN_GLOBAL = "__ARCULA_ORIGIN__";

interface PageOriginWindow {
  [PAGE_ORIGIN_GLOBAL]?: unknown;
}

const PageOriginContext = createContext<string>(DEFAULT_PAGE_ORIGIN);

/** Provide the origin the page head reads; the server and browser both do. */
export const PageOriginProvider: React.FC<{
  origin: string;
  children: ReactNode;
}> = ({ origin, children }) => (
  <PageOriginContext.Provider value={origin}>
    {children}
  </PageOriginContext.Provider>
);

/** The origin the current page renders canonical URLs against. */
export const usePageOrigin = (): string => useContext(PageOriginContext);

/**
 * The browser's origin: the value the host serialised, or the address the
 * document was actually served from when no value was injected.
 *
 * This is the only place in the browser that reads `window.location`; a page
 * head receives the answer through the provider, so its tags use the configured
 * origin rather than whatever host a non-canonical address happened to use.
 */
export const browserPageOrigin = (): string => {
  if (typeof window === "undefined") {
    return DEFAULT_PAGE_ORIGIN;
  }
  const injected = (window as unknown as PageOriginWindow)[PAGE_ORIGIN_GLOBAL];
  if (typeof injected === "string" && injected.trim() !== "") {
    return injected;
  }
  return window.location.origin || DEFAULT_PAGE_ORIGIN;
};
