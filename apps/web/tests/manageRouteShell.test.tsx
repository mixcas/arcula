// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { RouteObject } from "react-router-dom";

import { routes } from "@/routes";
import { renderRoute } from "./helpers/renderRoute";

// The shell's responsive props and the datatable resolve through Mantine's
// `matchMedia`; jsdom has none. An empty query answers true, as Chrome does.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  configurable: true,
  value: (query: string) => ({
    matches: query === "",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

/**
 * Every manage page arrives inside the authenticated shell.
 *
 * The PDF import page once lost its `ManageLayout` when its client-only page
 * replaced the fallback. Rendering the real route element catches that class of
 * wiring mistake for every manage address, including one added later, without
 * duplicating the layout in each page's own suite.
 */
const collectManagePaths = (list: readonly RouteObject[]): string[] =>
  list.flatMap((route) => [
    ...(route.path?.startsWith("/manage") ? [route.path] : []),
    ...(route.children ? collectManagePaths(route.children) : []),
  ]);

const concrete = (path: string): string =>
  path
    .replace(":catalogueId", "flores-solares-test")
    .replace(":selectionId", "winter-shortlist-test")
    .replace(":artworkId", "estudio-test")
    .replace(":jobId", "job-test")
    .replace(":tab?", "general");

// The two import addresses are client-only and lazy; `pdfImportPage.test.tsx`
// waits for the mounted page and proves its shell there.
const skipped = new Set([
  "/manage/catalogue/:catalogueId/import/pdf",
  "/manage/catalogue/:catalogueId/import/pdf/:jobId",
]);

const manageRoutes = collectManagePaths(routes).filter(
  (path) => !skipped.has(path),
);

const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

afterEach(cleanup);
afterAll(() => errorSpy.mockRestore());

describe("the manage routes", () => {
  it.each(manageRoutes)("renders %s inside the manage shell", (path) => {
    renderRoute(path, concrete(path));

    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
  });
});
