// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import ManageBreadcrumbs from "@/components/layout/ManageBreadcrumbs";

/**
 * The manage trail at its own seam: the breadcrumb component under the
 * providers it needs, with no auth, account menu or shell in the way. The
 * header's own suite still pins that the public chrome carries no trail.
 */
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Mantine resolves the colour scheme and responsive props through
// `matchMedia`, which jsdom has no implementation of. Answering `true` only
// for the empty query is what Chrome does, and it keeps responsive props
// from collapsing.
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

const renderAt = (path: string) =>
  render(
    <MantineProvider>
      <MemoryRouter initialEntries={[path]}>
        <ManageBreadcrumbs />
      </MemoryRouter>
    </MantineProvider>,
  );

const breadcrumbTrail = () =>
  screen.getByRole("navigation", { name: "Breadcrumb" });

afterEach(cleanup);

describe("ManageBreadcrumbs", () => {
  it("trails the catalogue and the current page, without the wordmark's own address", () => {
    renderAt("/manage/catalogue/my-collection-abc123/selections");

    const breadcrumbs = breadcrumbTrail();

    // The wordmark already leads to /manage; a Manage crumb beside it would
    // be the same control twice.
    expect(
      within(breadcrumbs).queryByRole("link", { name: "Manage" }),
    ).not.toBeInTheDocument();
    expect(
      within(breadcrumbs).getByRole("link", { name: "My collection" }),
    ).toHaveAttribute("href", "/manage/catalogue/my-collection-abc123");
    expect(within(breadcrumbs).getByText("Selections")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("keeps the selection list and the source catalogue in a Selection's trail", () => {
    renderAt(
      "/manage/catalogue/my-collection-abc123/selection/spring-show-def456",
    );

    const breadcrumbs = breadcrumbTrail();

    expect(
      within(breadcrumbs).getByRole("link", { name: "My collection" }),
    ).toHaveAttribute("href", "/manage/catalogue/my-collection-abc123");
    expect(
      within(breadcrumbs).getByRole("link", { name: "Selections" }),
    ).toHaveAttribute(
      "href",
      "/manage/catalogue/my-collection-abc123/selections",
    );
    expect(within(breadcrumbs).getByText("Spring show")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("links every crumb of the Selection builder to a real destination", () => {
    renderAt(
      "/manage/catalogue/my-collection-abc123/selection/spring-show-def456/pdf",
    );

    const breadcrumbs = breadcrumbTrail();

    expect(
      within(breadcrumbs).getByRole("link", { name: "My collection" }),
    ).toHaveAttribute("href", "/manage/catalogue/my-collection-abc123");
    expect(
      within(breadcrumbs).getByRole("link", { name: "Selections" }),
    ).toHaveAttribute(
      "href",
      "/manage/catalogue/my-collection-abc123/selections",
    );
    // The selection crumb used to fall through to `/manage`; it leads to the
    // Selection's own manage page.
    expect(
      within(breadcrumbs).getByRole("link", { name: "Spring show" }),
    ).toHaveAttribute(
      "href",
      "/manage/catalogue/my-collection-abc123/selection/spring-show-def456",
    );
    expect(within(breadcrumbs).getByText("PDF")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("falls back to the record's kind when a segment has no readable name", () => {
    // A bare id is a valid old address, and a name with nothing urlizable in
    // it produces `catalogue-{id}`; neither may put the id itself in the bar.
    renderAt("/manage/catalogue/abc123/artwork/def456");

    const breadcrumbs = breadcrumbTrail();

    expect(within(breadcrumbs).getByText("Catalogue")).toBeInTheDocument();
    expect(within(breadcrumbs).getByText("Artwork")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("leaves the dashboard without a trail, because the wordmark leads there", () => {
    renderAt("/manage");

    expect(
      screen.queryByRole("navigation", { name: "Breadcrumb" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["/manage/profile", "Account"],
    ["/manage/catalogue/new", "New catalogue"],
    ["/manage/catalogue/my-collection-abc123", "My collection"],
  ])("names a page with no deeper parent at %s", (path, label) => {
    renderAt(path);

    const breadcrumbs = breadcrumbTrail();

    expect(within(breadcrumbs).getByText(label)).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it.each([
    ["/manage/catalogue/my-collection-abc123/deleted", "Deleted artworks"],
    ["/manage/catalogue/my-collection-abc123/pdf", "PDF"],
    ["/manage/catalogue/my-collection-abc123/artwork/add", "Add artwork"],
    ["/manage/catalogue/my-collection-abc123/artwork/sunrise-7", "Sunrise"],
    ["/manage/catalogue/my-collection-abc123/settings/public", "Settings"],
    ["/manage/catalogue/my-collection-abc123/import/csv", "Import from CSV"],
    [
      "/manage/catalogue/my-collection-abc123/import/pdf/job-7",
      "Import from PDF",
    ],
  ])("names the current page at %s", (path, label) => {
    renderAt(path);

    const breadcrumbs = breadcrumbTrail();

    expect(
      within(breadcrumbs).getByRole("link", { name: "My collection" }),
    ).toHaveAttribute("href", "/manage/catalogue/my-collection-abc123");
    expect(within(breadcrumbs).getByText(label)).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
