import React from "react";
import { Outlet } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";

/**
 * The tree's one root route.
 *
 * `AuthProvider` lives here rather than around the whole router because it
 * uses the router's navigation (signing out navigates to `/login`). A data
 * router renders route elements inside its context, so the provider is inside
 * the router and every page is a child of it. Behaviour is unchanged: the
 * provider still holds its children until the client's session read settles.
 */
const RootRoute: React.FC = () => (
  <AuthProvider>
    <Outlet />
  </AuthProvider>
);

export default RootRoute;
