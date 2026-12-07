import {
  createBrowserRouter,
  RouterProvider,
  type HydrationState,
} from "react-router-dom";
import { hydrateRoot, type Root } from "react-dom/client";

import { readBrowserBootstrap, type AppBootstrap } from "./appBootstrap";
import { AppTree } from "./AppTree";
import { routes } from "./routes";
import { initTelemetry } from "./telemetry/logRocket";

export interface HydrateOptions {
  /** The same inputs the server rendered; tests pass them explicitly. */
  bootstrap?: AppBootstrap;
  /** Passed through to `hydrateRoot` so a test can count mismatches. */
  onRecoverableError?: (error: unknown) => void;
}

/**
 * Hydrate the document the server rendered.
 *
 * The browser router reads the static router's serialised hydration data, so
 * the first client render matches the server one. The result is the mounted
 * root, which a test can unmount; the real entry ignores it.
 */
export const hydrateApp = (options: HydrateOptions = {}): Root => {
  const bootstrap = options.bootstrap ?? readBrowserBootstrap();
  if (bootstrap === null) {
    throw new Error(
      "The page was not server-rendered: window.__ARCULA__ is missing",
    );
  }

  initTelemetry();
  const router = createBrowserRouter(routes, {
    hydrationData: bootstrap.router as HydrationState | undefined,
  });
  return hydrateRoot(
    document,
    <AppTree bootstrap={bootstrap}>
      <RouterProvider router={router} />
    </AppTree>,
    options.onRecoverableError
      ? { onRecoverableError: options.onRecoverableError }
      : undefined,
  );
};
