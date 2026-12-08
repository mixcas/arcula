import React from "react";
import { render, type RenderResult } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications } from "@mantine/notifications";
import {
  MemoryRouter,
  Route,
  Routes,
  type RouteObject,
} from "react-router-dom";

import { AuthContext, type AuthContextType } from "@/auth/AuthProvider";
import { routes } from "@/routes";

/**
 * A page test at the route seam.
 *
 * A page can be mounted directly and still pass while the route that owns its
 * layout, guard or provider is wrong — the PDF import page lost its manage
 * shell exactly that way. Render the element the real route table serves, with
 * the auth context a signed-in member would have, so the test exercises the
 * composition rather than the page in isolation.
 */
const auth: AuthContextType = {
  currentUser: {
    uid: "test-user",
    email: "owner@example.test",
    emailVerified: true,
    displayName: "Test Owner",
  },
  me: null,
  login: () => Promise.resolve(),
  logout: () => Promise.resolve(),
};

const findRoute = (path: string): RouteObject | undefined => {
  const walk = (list: readonly RouteObject[]): RouteObject | undefined => {
    for (const route of list) {
      if (route.path === path) return route;
      const child = route.children ? walk(route.children) : undefined;
      if (child) return child;
    }
    return undefined;
  };
  return walk(routes);
};

export const renderRoute = (
  routePath: string,
  concretePath: string = routePath,
): RenderResult => {
  const route = findRoute(routePath);
  if (!route?.element) {
    throw new Error(`the route table has no element at ${routePath}`);
  }

  return render(
    <MantineProvider env="test">
      <ModalsProvider>
        <Notifications />
        <AuthContext.Provider value={auth}>
          <MemoryRouter initialEntries={[concretePath]}>
            <Routes>
              <Route path={routePath} element={route.element} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </ModalsProvider>
    </MantineProvider>,
  );
};
