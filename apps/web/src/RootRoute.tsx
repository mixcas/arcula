import React, { useState } from "react";
import { Outlet } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";
import { browserPageOrigin, PageOriginProvider } from "./metadata/pageOrigin";

/**
 * The tree's one root route.
 *
 * `AuthProvider` lives here rather than around the whole router because it
 * uses the router's navigation (signing out navigates to `/login`). A data
 * router renders route elements inside its context, so the provider is inside
 * the router and every page is a child of it. Behaviour is unchanged: the
 * provider still holds its children until the client's session read settles.
 *
 * The origin provider is here for the same reason: every page head reads one
 * configured origin, and the host that renders the document supplies it to the
 * whole tree. The browser's value is the serialised configured origin, or the
 * origin the document was served from; a server host will pass its own.
 */
const RootRoute: React.FC = () => {
  // Read once: the document's origin cannot change without a new document.
  const [origin] = useState(browserPageOrigin);

  return (
    <PageOriginProvider origin={origin}>
      <AuthProvider>
        <Outlet />
      </AuthProvider>
    </PageOriginProvider>
  );
};

export default RootRoute;
