import React from "react";
import { Outlet } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";
import { DEFAULT_PAGE_ORIGIN } from "./appBootstrap";
import { useAppBootstrap } from "./appContext";
import { PageOriginProvider } from "./metadata/pageOrigin";

/**
 * The tree's one root route.
 *
 * `AuthProvider` lives here rather than around the whole router because it
 * uses the router's navigation (signing out navigates to `/login`). A data
 * router renders route elements inside its context, so the provider is inside
 * the router and every page is a child of it. The provider renders its
 * children unconditionally and uses the host-seeded user until the client's
 * session read settles, so the first paint already has the right header.
 *
 * The origin provider is here for the same reason: every page head reads one
 * configured origin, and the host that renders the document supplies it to the
 * whole tree. The browser's value is the origin serialised into `__ARCULA__`;
 * a server host passes its own. A tree rendered without the host bootstrap
 * falls back to the local default, never to `window.location`.
 */
const RootRoute: React.FC = () => {
  // Read once: the document's origin cannot change without a new document.
  const bootstrap = useAppBootstrap();
  const origin = bootstrap?.origin ?? DEFAULT_PAGE_ORIGIN;

  return (
    <PageOriginProvider origin={origin}>
      <AuthProvider>
        <Outlet />
      </AuthProvider>
    </PageOriginProvider>
  );
};

export default RootRoute;
