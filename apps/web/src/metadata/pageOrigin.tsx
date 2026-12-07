import React, { createContext, useContext, type ReactNode } from "react";

import { DEFAULT_PAGE_ORIGIN } from "../appBootstrap";

/**
 * The configured origin a page's canonical URL is built from.
 *
 * The host serialises `CLIENT_ORIGIN` into the document (ADR-0020) and the
 * browser passes it here through `__ARCULA__`; a page head never reads
 * `window.location`. The fallback is only for a tree rendered without the host
 * bootstrap (a test that renders the route table directly), never a second
 * source of production configuration.
 */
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
