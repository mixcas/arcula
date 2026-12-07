import React, { createContext, useContext, type ReactNode } from "react";

import type { AppBootstrap } from "./appBootstrap";

/**
 * The host's inputs, available to the tree after `Html` renders them.
 *
 * The provider sits inside the page wrapper and outside the router, so the
 * root route can read the configured origin and the seeded session no matter
 * which host rendered it. Tests that render the route table directly see no
 * provider and fall back to their browser-rendered values.
 */
const AppBootstrapContext = createContext<AppBootstrap | null>(null);

export const AppBootstrapProvider: React.FC<{
  value: AppBootstrap;
  children: ReactNode;
}> = ({ value, children }) => (
  <AppBootstrapContext.Provider value={value}>
    {children}
  </AppBootstrapContext.Provider>
);

/** The host's inputs, or `null` outside a rendered document. */
export const useAppBootstrap = (): AppBootstrap | null =>
  useContext(AppBootstrapContext);
