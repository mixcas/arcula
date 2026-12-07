import React, { type ReactNode } from "react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications } from "@mantine/notifications";

import { AppBootstrapProvider } from "./appContext";
import type { AppBootstrap } from "./appBootstrap";
import Html from "./Html";
import { mantineTheme } from "./theme";

/**
 * The app's one provider tree, rendered identically on both sides.
 *
 * `Html` must be outermost because Mantine renders its runtime `<style>` tags
 * in the body; wrapping `<html>` with the provider puts them outside the
 * document React controls. The bootstrap provider sits inside the wrapper and
 * outside the router, which is where the root route reads its origin and
 * session. The router — static on the server, browser on the client — is the
 * only difference between the two entries.
 */
export const AppTree: React.FC<{
  bootstrap: AppBootstrap;
  children: ReactNode;
}> = ({ bootstrap, children }) => (
  <Html bootstrap={bootstrap}>
    <AppBootstrapProvider value={bootstrap}>
      <React.StrictMode>
        <MantineProvider theme={mantineTheme}>
          {/* Two app-wide providers, both only a *place* to render things:
              `useModals()` throws without ModalsProvider, and Notifications is
              where a toast lands. They are rendered on both sides so the
              hydrated tree matches the server's. */}
          <ModalsProvider>
            <Notifications />
            {children}
          </ModalsProvider>
        </MantineProvider>
      </React.StrictMode>
    </AppBootstrapProvider>
  </Html>
);
