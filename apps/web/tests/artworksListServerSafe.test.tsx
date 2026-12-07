// @vitest-environment jsdom
// The manage artwork list is rendered on the server before the browser
// hydrates it (ADR-0020). Its first render therefore cannot read the viewport
// or browser storage: a stored Table or sort, or a wide window, would make the
// browser's first render disagree with the server's and React would throw the
// tree away. The remembered preference and the measured column count belong in
// an effect, after mount.
//
// `renderToString` is the server's own entry point, but it runs here with the
// test's `localStorage` and `matchMedia` in place — a deliberately harsher
// environment than the real server. If the component reads either during the
// initial render, this test sees it and goes red.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ArtworksList from "@/components/manage/catalogue/ArtworksList";
import { STORAGE_KEY } from "@/userSettings";
import type { Artwork } from "@arcula/shared";

vi.mock("@/services/artworkService", () => ({
  artworkService: { softDeleteArtworks: vi.fn() },
}));

vi.mock("@/services/selectionService", () => ({
  selectionService: {
    list: vi.fn(),
    create: vi.fn(),
    addWorks: vi.fn(),
  },
}));

const artwork = (overrides: Partial<Artwork> & { id: string }): Artwork => ({
  userId: "user-1",
  title: "Untitled",
  artistName: "Unknown",
  documents: [],
  photos: [],
  catalogueId: "catalogue1",
  status: "published",
  deletedAt: null,
  ...overrides,
});

const ListTree: React.FC<{ artworks: Artwork[] }> = ({ artworks }) => (
  <MantineProvider>
    <ModalsProvider>
      <MemoryRouter>
        <ArtworksList
          artworks={artworks}
          catalogueParam="my-catalogue-catalogue1"
          onDeleted={vi.fn()}
        />
      </MemoryRouter>
    </ModalsProvider>
  </MantineProvider>
);

// Row order as rendered, one title per row. The datatable renders records
// verbatim, so the order is the list's own sort result.
const visibleTitles = (): string[] =>
  screen
    .getAllByRole("row")
    .slice(1) // drop the header row
    .map((row) => row.textContent?.match(/Art \d/)?.[0] ?? "");

// A browser-like viewport for the test: every query answers `matches`. In the
// real server there is no `window.matchMedia` at all; answering `true` here is
// how we prove the first render does not consult it.
const stubWideViewport = () => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "" || query.includes("min-width"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
};

describe("ArtworksList's first render", () => {
  afterEach(cleanup);

  beforeEach(() => {
    localStorage.clear();
    stubWideViewport();
  });

  it("renders the default view and sort before applying a stored preference after mount", async () => {
    // The stored choices differ from both defaults: Table rather than Grid,
    // and Artist Z-A rather than Title A-Z. The fixture's title and artist
    // orders are inverses, so either preference leaking into the first render
    // is visible in the output.
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        artworksView: "table",
        artworksSort: "artist-desc",
      }),
    );
    const artworks = [
      artwork({ id: "a", title: "Art 1", artistName: "Abbey" }),
      artwork({ id: "b", title: "Art 2", artistName: "Zebra" }),
    ];

    const serverHtml = renderToString(<ListTree artworks={artworks} />);

    // The server rendered the default Grid, in Title A-Z order: no table at
    // all, and Art 1 before Art 2. The stored Table and Artist Z-A are not
    // read until the effect runs in the browser.
    expect(serverHtml).not.toContain("<table");
    expect(serverHtml.indexOf("Art 1")).toBeLessThan(
      serverHtml.indexOf("Art 2"),
    );

    render(<ListTree artworks={artworks} />);

    // After mount the stored preference is applied: the Table, with Zebra
    // (Art 2) before Abbey (Art 1).
    await waitFor(() => expect(screen.getByRole("table")).toBeTruthy());
    expect(visibleTitles()).toEqual(["Art 2", "Art 1"]);
  });

  it("starts the grid at one column and takes the measured viewport after mount", async () => {
    // A wide window: both the 48em and 62em queries match, so once the effect
    // has measured it the grid is three columns. The server has no viewport,
    // so its render — and the browser's first render — must be one column.
    const artworks = [artwork({ id: "a", title: "Art 1" })];

    const serverHtml = renderToString(<ListTree artworks={artworks} />);
    expect(serverHtml).toContain("repeat(1, minmax(0, 1fr))");

    render(<ListTree artworks={artworks} />);

    await waitFor(() =>
      expect(screen.getByRole("list").style.gridTemplateColumns).toBe(
        "repeat(3, minmax(0, 1fr))",
      ),
    );
  });
});
