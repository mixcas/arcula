// @vitest-environment jsdom
//
// The route table is the app's serving contract: every address in
// docs/specs/page-metadata.md must resolve to its own page, and an address that
// is not in the table must reach the catch-all loader, which redirects to the
// landing page. A route is pinned by its matched path rather than by comparing
// the array to itself, so removing a route fails here (the catch-all would
// answer instead) and moving one fails here too.
//
// The redirect is driven through a real data router: the catch-all is a loader,
// not a client-side <Navigate>, so this is the only place the redirect's
// behaviour is observable without a server renderer.
import { describe, expect, it, vi } from "vitest";
import { createMemoryRouter, matchRoutes } from "react-router-dom";

import { routes } from "@/routes";

const anchored: [address: string, routePath: string][] = [
  ["/", "/"],
  ["/login", "/login"],
  ["/signup", "/signup"],
  ["/consent", "/consent"],
  ["/reset-password", "/reset-password"],
  ["/reset-password/tok-from-mail", "/reset-password/:token"],
  ["/invite/tok-from-mail", "/invite/:token"],
  ["/manage", "/manage"],
  ["/manage/catalogue/new", "/manage/catalogue/new"],
  ["/manage/profile", "/manage/profile"],
  ["/manage/catalogue/c1", "/manage/catalogue/:catalogueId"],
  ["/manage/catalogue/c1/deleted", "/manage/catalogue/:catalogueId/deleted"],
  [
    "/manage/catalogue/c1/artwork/add",
    "/manage/catalogue/:catalogueId/artwork/add",
  ],
  [
    "/manage/catalogue/c1/selections",
    "/manage/catalogue/:catalogueId/selections",
  ],
  [
    "/manage/catalogue/c1/selection/s1",
    "/manage/catalogue/:catalogueId/selection/:selectionId",
  ],
  [
    "/manage/catalogue/c1/artwork/a1",
    "/manage/catalogue/:catalogueId/artwork/:artworkId",
  ],
  [
    "/manage/catalogue/c1/settings",
    "/manage/catalogue/:catalogueId/settings/:tab?",
  ],
  [
    "/manage/catalogue/c1/settings/public",
    "/manage/catalogue/:catalogueId/settings/:tab?",
  ],
  [
    "/manage/catalogue/c1/import/csv",
    "/manage/catalogue/:catalogueId/import/csv",
  ],
  [
    "/manage/catalogue/c1/import/pdf",
    "/manage/catalogue/:catalogueId/import/pdf",
  ],
  [
    "/manage/catalogue/c1/import/pdf/j1",
    "/manage/catalogue/:catalogueId/import/pdf/:jobId",
  ],
  ["/catalogue/c1", "/catalogue/:catalogueId"],
  ["/catalogue/c1/artwork/a1", "/catalogue/:catalogueId/artwork/:artworkId"],
  ["/selection/s1", "/selection/:selectionId"],
  ["/selection/s1/artwork/a1", "/selection/:selectionId/artwork/:artworkId"],
  ["/selection/s1/pdf", "/selection/:selectionId/pdf"],
  ["/catalogue/c1/pdf", "/catalogue/:catalogueId/pdf"],
];

describe("the route table", () => {
  it.each(anchored)("%s resolves to %s", (address, routePath) => {
    const matches = matchRoutes(routes, address);

    expect(matches?.at(-1)?.route.path).toBe(routePath);
  });

  it("sends an unknown address to / through the catch-all loader", async () => {
    const router = createMemoryRouter(routes, { initialEntries: ["/"] });

    await router.navigate("/no-such-page-here");

    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });
});
