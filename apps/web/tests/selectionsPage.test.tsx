// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications, notifications } from "@mantine/notifications";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  catalogueSlug,
  selectionSlug,
  type Catalogue,
  type SelectionPageRow,
} from "@arcula/shared";

import SelectionsPage from "@/components/manage/catalogue/SelectionsPage";
import { catalogueService } from "@/services/catalogueService";
import { ApiRequestError } from "@/services/api";
import { selectionService } from "@/services/selectionService";

/**
 * The Catalogue's Selections list, at the page seam: what a member sees on the
 * first visit, what a populated list says about each Selection, and the create
 * flow from the empty state through the refetch.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/catalogueService", () => ({
  catalogueService: { getCatalogue: vi.fn() },
}));

vi.mock("@/services/selectionService", () => ({
  selectionService: {
    list: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
  },
}));

// The viewport stub. A wide one answers exactly the shared grid's medium
// breakpoint — Mantine's `md`, 62em — so a drift to another query fails the
// two-column test; the default is narrow, so the grid paints one column.
const stubViewport = (wide = false) => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query === "" || (wide && query === "(min-width: 62em)"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
};
stubViewport();

/* eslint-disable @typescript-eslint/unbound-method */
const getCatalogue = vi.mocked(catalogueService.getCatalogue);
const listSelections = vi.mocked(selectionService.list);
const createSelection = vi.mocked(selectionService.create);
const removeSelection = vi.mocked(selectionService.remove);
/* eslint-enable @typescript-eslint/unbound-method */

const CATALOGUE_ID = "cccccccccccccccccccc";
const CATALOGUE_NAME = "Flores Solares";
const CATALOGUE_SLUG = catalogueSlug(CATALOGUE_NAME, CATALOGUE_ID);

const catalogue: Catalogue = {
  id: CATALOGUE_ID,
  name: CATALOGUE_NAME,
  kind: "collection",
  userId: "u1",
  isPublic: false,
  role: "owner",
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

const row = (
  overrides: Partial<SelectionPageRow> & { id: string; name: string },
): SelectionPageRow => ({
  catalogueId: CATALOGUE_ID,
  isPublic: false,
  isPasswordProtected: false,
  workCount: 0,
  coverUrls: [],
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: {
    seconds: Math.floor((Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000),
    nanoseconds: 0,
  },
  ...overrides,
});

const AddressProbe: React.FC = () => {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  return (
    <>
      <div data-testid="address">{location.pathname + location.search}</div>
      <div data-testid="navigation-type">{navigationType}</div>
      {/* The address is the source of truth, so the probe can drive it the way
          a link, Back or Forward would: a route change the page did not type. */}
      <button
        onClick={() =>
          void navigate(`/manage/catalogue/${CATALOGUE_ID}/selections?q=winter`)
        }
      >
        Go to winter
      </button>
      <button onClick={() => void navigate(-1)}>Back</button>
      <button onClick={() => void navigate(1)}>Forward</button>
    </>
  );
};

const renderPage = (entry = `/manage/catalogue/${CATALOGUE_ID}/selections`) =>
  render(
    <MantineProvider env="test">
      <ModalsProvider>
        <Notifications />
        <MemoryRouter initialEntries={[entry]}>
          <AddressProbe />
          <Routes>
            <Route
              path="/manage/catalogue/:catalogueId/selections"
              element={<SelectionsPage />}
            />
          </Routes>
        </MemoryRouter>
      </ModalsProvider>
    </MantineProvider>,
  );

const dialog = async () => {
  const found = await screen.findAllByRole("dialog");
  return found[found.length - 1];
};

// What a collector who has not chosen a view gets. The Grid is the default, so
// a test about the Table — the second view since that default arrived — has to
// ask for it.
const startInTable = () =>
  localStorage.setItem(
    "arcula.userSettings",
    JSON.stringify({ version: 1, selectionsView: "table" }),
  );

// The toggle's two segments, by the names their tooltips and aria-labels share.
const gridSegment = () => screen.getByRole("radio", { name: "Grid" });
const tableSegment = () => screen.getByRole("radio", { name: "Table" });
const cardCheckbox = (name: string) =>
  screen.getByRole("checkbox", { name: `Select ${name}` });
const tableShown = () => screen.findByRole("table");

beforeEach(() => {
  getCatalogue.mockResolvedValue(catalogue);
  listSelections.mockResolvedValue([]);
  // The list reads its remembered view on mount, so a test that does not say
  // what is stored must start from nothing.
  localStorage.clear();
  // A test that widens the viewport must not leak it into the next one.
  stubViewport();
});

afterEach(() => {
  cleanup();
  notifications.clean();
  vi.clearAllMocks();
});

describe("SelectionsPage", () => {
  it("explains what a Selection is on the first visit", async () => {
    renderPage();

    expect(await screen.findByText("No selections yet")).toBeInTheDocument();
    // The header and the empty state are two controls with different words, so
    // neither is announced as the same button twice.
    expect(
      screen.getByRole("button", { name: "Create selection" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create your first selection" }),
    ).toBeInTheDocument();
    // The panel sits outside the datatable: its `emptyState` is an overlay the
    // library's stylesheet makes `pointer-events: none` (apps/web/AGENTS.md).
    expect(
      screen
        .getByRole("button", { name: "Create your first selection" })
        .closest(".mantine-datatable"),
    ).toBeNull();
  });

  it("lists each Selection's name, visibility, work count and last change", async () => {
    startInTable();
    listSelections.mockResolvedValue([
      row({ id: "s1", name: "Fair 2026", workCount: 3 }),
      row({ id: "s2", name: "Gallery shortlist", workCount: 1 }),
    ]);
    renderPage();
    await tableShown();

    expect(await screen.findByText("Fair 2026")).toBeInTheDocument();
    expect(screen.getByText("Gallery shortlist")).toBeInTheDocument();
    expect(screen.getByText("3 artworks")).toBeInTheDocument();
    expect(screen.getByText("1 artwork")).toBeInTheDocument();
    expect(screen.getAllByText("Private")).toHaveLength(2);
    expect(screen.getAllByText(/ago$/).length).toBe(2);

    // The row action is the way in, at the Selection's slugged manage address.
    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toBe(
        `/manage/catalogue/${CATALOGUE_SLUG}/selections`,
      ),
    );
    expect(
      screen.getByRole("link", { name: "Open Fair 2026" }),
    ).toHaveAttribute(
      "href",
      `/manage/catalogue/${CATALOGUE_SLUG}/selection/${selectionSlug(
        "Fair 2026",
        "s1",
      )}`,
    );
  });

  it("creates from the empty state, refetches and then notifies", async () => {
    const created = row({ id: "s3", name: "Fair 2026" });
    listSelections.mockResolvedValueOnce([]).mockResolvedValueOnce([created]);
    createSelection.mockResolvedValue(created);
    renderPage();

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Create your first selection",
      }),
    );
    const modal = await dialog();
    await userEvent.type(
      within(modal).getByRole("textbox", { name: /^Name/ }),
      "  Fair 2026 ",
    );
    await userEvent.type(
      within(modal).getByRole("textbox", { name: /^Description/ }),
      "  Twelve works for the fair. ",
    );
    await userEvent.click(
      within(modal).getByRole("button", { name: "Create selection" }),
    );

    await waitFor(() =>
      expect(createSelection).toHaveBeenCalledWith(CATALOGUE_ID, {
        name: "Fair 2026",
        description: "Twelve works for the fair.",
      }),
    );
    // The list is the source of truth: the created row arrives through the
    // refetch, not through a local splice.
    expect(await screen.findByText("Fair 2026")).toBeInTheDocument();
    expect(listSelections.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText("Selection created")).toBeInTheDocument();
  });

  it("confirms and deletes a Selection from its row, then refetches", async () => {
    startInTable();
    const kept = row({ id: "s2", name: "Gallery shortlist" });
    listSelections
      .mockResolvedValueOnce([row({ id: "s1", name: "Fair 2026" }), kept])
      .mockResolvedValueOnce([kept]);
    removeSelection.mockResolvedValue(undefined);
    renderPage();
    await tableShown();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Fair 2026" }),
    );
    const confirm = await dialog();
    // The one fact the spec makes the dialog carry: this is not deleting art.
    expect(
      within(confirm).getByText(
        /artworks, their photos and the catalogue are untouched/i,
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete" }),
    );

    await waitFor(() =>
      expect(removeSelection).toHaveBeenCalledWith(CATALOGUE_ID, "s1"),
    );
    expect(await screen.findByText("Selection deleted")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Gallery shortlist")).toBeInTheDocument();
    expect(listSelections.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("address").textContent).toBe(
      `/manage/catalogue/${CATALOGUE_SLUG}/selections`,
    );
  });

  it("keeps the dialog and the row when the delete fails", async () => {
    startInTable();
    listSelections.mockResolvedValue([row({ id: "s1", name: "Fair 2026" })]);
    removeSelection.mockRejectedValue(new Error("network"));
    renderPage();
    await tableShown();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Fair 2026" }),
    );
    const confirm = await dialog();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete" }),
    );

    const failed = await dialog();
    expect(
      within(failed).getByRole("button", { name: "Delete" }),
    ).toBeEnabled();
    expect(screen.getByText("Fair 2026")).toBeInTheDocument();
    expect(listSelections.mock.calls).toHaveLength(1);
  });

  it("still reports a successful delete when the list cannot be read back", async () => {
    startInTable();
    listSelections
      .mockResolvedValueOnce([row({ id: "s1", name: "Fair 2026" })])
      .mockRejectedValueOnce(new Error("offline"));
    removeSelection.mockResolvedValue(undefined);
    renderPage();
    await tableShown();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Fair 2026" }),
    );
    await userEvent.click(
      within(await dialog()).getByRole("button", { name: "Delete" }),
    );

    // The delete landed: the dialog closes and the notice is not a false
    // "nothing was deleted". The failed refresh is reported on the page.
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(await screen.findByText("Selection deleted")).toBeInTheDocument();
    expect(
      await screen.findByText("Could not load the selections. Try again."),
    ).toBeInTheDocument();
  });

  it("deletes nothing when the row confirmation is cancelled", async () => {
    startInTable();
    listSelections.mockResolvedValue([row({ id: "s1", name: "Fair 2026" })]);
    renderPage();
    await tableShown();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Fair 2026" }),
    );
    const confirm = await dialog();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Cancel" }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(removeSelection).not.toHaveBeenCalled();
    expect(screen.getByText("Fair 2026")).toBeInTheDocument();
  });

  it("falls back to the empty state after the last Selection is deleted", async () => {
    startInTable();
    listSelections
      .mockResolvedValueOnce([row({ id: "s1", name: "Fair 2026" })])
      .mockResolvedValueOnce([]);
    removeSelection.mockResolvedValue(undefined);
    renderPage();
    await tableShown();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Fair 2026" }),
    );
    await userEvent.click(
      within(await dialog()).getByRole("button", { name: "Delete" }),
    );

    expect(await screen.findByText("No selections yet")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete Fair 2026" }),
    ).not.toBeInTheDocument();
  });

  it("deletes the checked Selections together and clears the checkboxes", async () => {
    startInTable();
    const kept = row({ id: "s3", name: "Gallery shortlist" });
    listSelections
      .mockResolvedValueOnce([
        row({ id: "s1", name: "Fair 2026" }),
        row({ id: "s2", name: "Winter show" }),
        kept,
      ])
      .mockResolvedValueOnce([kept]);
    removeSelection.mockResolvedValue(undefined);
    renderPage();
    await tableShown();

    // [0] is the header's select all; the rest are rows. The list is in Name
    // A–Z order, so the third fixture (Winter show) is the second row.
    const checkboxes = await screen.findAllByRole("checkbox");
    await userEvent.click(checkboxes[1]);
    await userEvent.click(checkboxes[3]);
    expect(screen.getByText(/2 selected/)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Delete selected (2)" }),
    );
    const confirm = await dialog();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete" }),
    );

    await waitFor(() =>
      expect(removeSelection).toHaveBeenCalledWith(CATALOGUE_ID, "s1"),
    );
    expect(removeSelection).toHaveBeenCalledWith(CATALOGUE_ID, "s2");
    expect(removeSelection).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByText(/2 selections were removed/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText(/selected/)).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Gallery shortlist")).toBeInTheDocument();
    expect(listSelections.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("arms the bulk control with one pick and cancels without deleting", async () => {
    startInTable();
    listSelections.mockResolvedValue([
      row({ id: "s1", name: "Fair 2026" }),
      row({ id: "s2", name: "Winter show" }),
    ]);
    renderPage();
    await tableShown();

    const checkboxes = await screen.findAllByRole("checkbox");
    await userEvent.click(checkboxes[1]);
    expect(
      screen.getByRole("button", { name: "Delete selected (1)" }),
    ).toBeInTheDocument();
    // Unchecking puts the control away again.
    await userEvent.click(checkboxes[1]);
    expect(
      screen.queryByRole("button", { name: /Delete selected/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(checkboxes[1]);

    await userEvent.click(
      screen.getByRole("button", { name: "Delete selected (1)" }),
    );
    const confirm = await dialog();
    expect(
      within(confirm).getByText("Delete 1 selection?"),
    ).toBeInTheDocument();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Cancel" }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(removeSelection).not.toHaveBeenCalled();
    expect(screen.getByText(/1 selected/)).toBeInTheDocument();
  });

  it("shows what remains and explains a partial bulk failure", async () => {
    startInTable();
    const failed = row({ id: "s2", name: "Winter show" });
    listSelections
      .mockResolvedValueOnce([row({ id: "s1", name: "Fair 2026" }), failed])
      .mockResolvedValueOnce([failed]);
    removeSelection.mockImplementation((_catalogueId, id) =>
      id === "s2"
        ? Promise.reject(new ApiRequestError(500, "unknown", "Server error"))
        : Promise.resolve(),
    );
    renderPage();
    await tableShown();

    const checkboxes = await screen.findAllByRole("checkbox");
    await userEvent.click(checkboxes[1]);
    await userEvent.click(checkboxes[2]);
    await userEvent.click(
      screen.getByRole("button", { name: "Delete selected (2)" }),
    );
    await userEvent.click(
      within(await dialog()).getByRole("button", { name: "Delete" }),
    );

    const alert = await dialog();
    // An API reason may prefix the sentence, but must never replace it.
    expect(
      within(alert).getByText(/some selections could not be deleted/i),
    ).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Delete" })).toBeEnabled();
    // The refetch is the source of truth: the one that landed is gone, the one
    // that failed is still on screen, and no tick survives to be trusted.
    await waitFor(() =>
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Winter show")).toBeInTheDocument();
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument();
    expect(listSelections.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  describe("the card view", () => {
    it("opens in Grid with a Table/Grid toggle named for the page", async () => {
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026" }),
        row({ id: "s2", name: "Winter show" }),
      ]);
      renderPage();

      expect(
        await screen.findByRole("radiogroup", {
          name: "Selections manage view",
        }),
      ).toBeInTheDocument();
      // Nothing is stored, so the first visit lands on the surface's default.
      expect(gridSegment()).toBeChecked();
      expect(screen.queryByRole("table")).toBeNull();
      expect(await screen.findAllByRole("listitem")).toHaveLength(2);
    });

    it("switches to the table, keeps its contract, and remembers the choice", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026", workCount: 3 }),
        row({ id: "s2", name: "Gallery shortlist", workCount: 1 }),
      ]);
      const { unmount } = renderPage();

      await user.click(await screen.findByRole("radio", { name: "Table" }));
      await tableShown();

      // The table is the same one it always was: the data columns, the pinned
      // Open/Delete actions and the header checkbox.
      expect(screen.getByText("3 artworks")).toBeInTheDocument();
      expect(screen.getByText("1 artwork")).toBeInTheDocument();
      expect(screen.getAllByText("Private")).toHaveLength(2);
      // [0] is the table's own header checkbox; the other two are the rows.
      expect(screen.getAllByRole("checkbox")).toHaveLength(3);
      await waitFor(() =>
        expect(screen.getByTestId("address").textContent).toBe(
          `/manage/catalogue/${CATALOGUE_SLUG}/selections`,
        ),
      );
      expect(
        screen.getByRole("link", { name: "Open Fair 2026" }),
      ).toHaveAttribute(
        "href",
        `/manage/catalogue/${CATALOGUE_SLUG}/selection/${selectionSlug(
          "Fair 2026",
          "s1",
        )}`,
      );

      // The choice is remembered under the one settings key.
      expect(
        JSON.parse(localStorage.getItem("arcula.userSettings") ?? "null"),
      ).toMatchObject({ selectionsView: "table" });

      // A remount reads it back rather than opening in Grid again.
      unmount();
      renderPage();
      await tableShown();
      expect(tableSegment()).toBeChecked();
    });

    it("links a card to its manage page and offers Web and Public PDF in new tabs", async () => {
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026", isPublic: false }),
      ]);
      renderPage();

      await waitFor(() =>
        expect(screen.getByTestId("address").textContent).toBe(
          `/manage/catalogue/${CATALOGUE_SLUG}/selections`,
        ),
      );

      // The name is the only real router link, and it carries the shared
      // stretched-card class so a click anywhere opens the Selection.
      const nameLink = screen.getByRole("link", { name: "Fair 2026" });
      expect(nameLink).toHaveClass("card__stretched-link");
      expect(nameLink).toHaveAttribute(
        "href",
        `/manage/catalogue/${CATALOGUE_SLUG}/selection/${selectionSlug(
          "Fair 2026",
          "s1",
        )}`,
      );

      // The two visitor-facing actions are plain links to a new document. They
      // render for a private Selection too: its public page says it is private
      // rather than vanishing from the card.
      const slug = selectionSlug("Fair 2026", "s1");
      expect(screen.getByText("Private")).toBeInTheDocument();
      const web = screen.getByRole("link", { name: "Web" });
      expect(web).toHaveAttribute("href", `/selection/${slug}`);
      expect(web).toHaveAttribute("target", "_blank");
      expect(web).toHaveAttribute("rel", "noopener noreferrer");

      const pdf = screen.getByRole("link", { name: "Public PDF" });
      expect(pdf).toHaveAttribute("href", `/selection/${slug}/pdf`);
      expect(pdf).toHaveAttribute("target", "_blank");
      expect(pdf).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("names each card's checkbox and Delete after its Selection", async () => {
      listSelections.mockResolvedValue([row({ id: "s1", name: "Fair 2026" })]);
      renderPage();

      expect(
        await screen.findByRole("checkbox", { name: "Select Fair 2026" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Delete Fair 2026" }),
      ).toBeInTheDocument();
    });

    it("names the three visibility states as the table always has", async () => {
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Draft" }),
        row({
          id: "s2",
          name: "Locked",
          isPublic: true,
          isPasswordProtected: true,
        }),
        row({
          id: "s3",
          name: "Live",
          isPublic: true,
          isPasswordProtected: false,
        }),
      ]);
      renderPage();

      expect(await screen.findByText("Private")).toBeInTheDocument();
      expect(screen.getByText("Protected")).toBeInTheDocument();
      expect(screen.getByText("Public")).toBeInTheDocument();
    });

    describe("the card's covers", () => {
      const covers = [
        "/api/v1/media?key=a",
        "/api/v1/media?key=b",
        "/api/v1/media?key=c",
        "/api/v1/media?key=d",
      ];

      /** The tiles actually painted, in DOM order. */
      const tiles = (container: HTMLElement): HTMLImageElement[] =>
        Array.from(
          container.querySelectorAll<HTMLImageElement>(
            "[data-testid='selection-mosaic'] img",
          ),
        );

      it("paints the covers over the monogram, decorative and lazy", async () => {
        listSelections.mockResolvedValue([
          row({ id: "s1", name: "Fair 2026", coverUrls: covers }),
        ]);
        const { container } = renderPage();
        await screen.findByRole("heading", { level: 2, name: "Fair 2026" });

        // The row's array is the curator's order: the card paints what it
        // receives, first tile first.
        expect(
          tiles(container).map((tile) => tile.getAttribute("src")),
        ).toEqual(covers);

        // The mosaic is painted inside the panel the card already marks
        // decorative, with the monogram still beneath it, so the card's name is
        // heard once and no anonymous image is read.
        const mosaic = screen.getByTestId("selection-mosaic");
        const panel = mosaic.closest<HTMLElement>("[aria-hidden='true']");
        expect(panel).not.toBeNull();
        expect(within(panel as HTMLElement).getByText("F")).toBeInTheDocument();
        // Absolute over the reserved panel, so the card never resizes as the
        // images arrive.
        expect(mosaic.style.position).toBe("absolute");

        for (const tile of tiles(container)) {
          expect(tile).toHaveAttribute("alt", "");
          expect(tile).toHaveAttribute("loading", "lazy");
          expect(tile).toHaveAttribute("decoding", "async");
        }
      });

      it("drops a failed tile and keeps the survivors in order", async () => {
        listSelections.mockResolvedValue([
          row({ id: "s1", name: "Fair 2026", coverUrls: covers }),
        ]);
        const { container } = renderPage();
        await screen.findByRole("heading", { level: 2, name: "Fair 2026" });
        expect(tiles(container)).toHaveLength(4);

        fireEvent.error(tiles(container)[1]);

        // Any tile can fail; the survivors keep the server's order and re-lay
        // as the three-tile arrangement rather than a four-tile grid with a
        // hole.
        expect(
          tiles(container).map((tile) => tile.getAttribute("src")),
        ).toEqual([covers[0], covers[2], covers[3]]);
        expect(
          screen.getByTestId("selection-mosaic").style.gridTemplateColumns,
        ).toBe("minmax(0, 1fr) minmax(0, 1fr)");
        expect(tiles(container)[0].style.gridRow).toBe("span 2");
      });

      it("returns to the monogram when no cover survives", async () => {
        listSelections.mockResolvedValue([
          row({
            id: "s1",
            name: "Fair 2026",
            coverUrls: [covers[0]],
          }),
        ]);
        const { container } = renderPage();
        await screen.findByRole("heading", { level: 2, name: "Fair 2026" });

        fireEvent.error(tiles(container)[0]);

        expect(screen.queryByTestId("selection-mosaic")).toBeNull();
        // No broken-image glyph: the failed <img> is gone, not hidden.
        expect(container.querySelector("img")).toBeNull();
        expect(screen.getByText("F")).toBeInTheDocument();
      });
    });

    it("renders one card per row in the shared semantic list at the narrow default", async () => {
      listSelections.mockResolvedValue([row({ id: "s1", name: "Fair 2026" })]);
      renderPage();

      // The shared grid's narrow arrangement, inside the shared semantic list.
      // The dashboard suite is the one place that pins the two-card counts.
      const list = await screen.findByRole("list");
      expect(list.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");
      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    });

    it("gives a lone selection the full width even above the breakpoint", async () => {
      stubViewport(true);
      listSelections.mockResolvedValue([row({ id: "s1", name: "Fair 2026" })]);
      renderPage();

      // A wide viewport must not halve the only card in the list.
      const list = await screen.findByRole("list");
      await waitFor(() =>
        expect(list.style.gridTemplateColumns).toBe(
          "repeat(1, minmax(0, 1fr))",
        ),
      );
      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    });

    it("selects the visible page from one control and flips it to Clear selection", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026" }),
        row({ id: "s2", name: "Winter show" }),
      ]);
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Fair 2026" });
      await user.click(screen.getByRole("button", { name: "Select all" }));

      expect(cardCheckbox("Fair 2026")).toBeChecked();
      expect(cardCheckbox("Winter show")).toBeChecked();
      expect(
        screen.getByRole("button", { name: "Clear selection" }),
      ).toBeInTheDocument();
      expect(screen.getByText(/2 selected/)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clear selection" }));
      expect(cardCheckbox("Fair 2026")).not.toBeChecked();
      expect(cardCheckbox("Winter show")).not.toBeChecked();
      expect(
        screen.getByRole("button", { name: "Select all" }),
      ).toBeInTheDocument();
    });

    it("keeps the ticks when the view changes", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026" }),
        row({ id: "s2", name: "Winter show" }),
      ]);
      renderPage();

      await user.click(
        await screen.findByRole("checkbox", { name: "Select Fair 2026" }),
      );
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();

      await user.click(tableSegment());
      await tableShown();
      // [0] is the header's select all; the first row is Fair 2026.
      const tableCheckboxes = screen.getAllByRole("checkbox");
      expect(tableCheckboxes[1]).toBeChecked();
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();

      await user.click(gridSegment());
      expect(
        await screen.findByRole("checkbox", { name: "Select Fair 2026" }),
      ).toBeChecked();
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();
    });

    it("confirms and deletes from a card, and a cancelled delete keeps the ticks", async () => {
      const user = userEvent.setup();
      const kept = row({ id: "s2", name: "Gallery shortlist" });
      listSelections
        .mockResolvedValueOnce([row({ id: "s1", name: "Fair 2026" }), kept])
        .mockResolvedValueOnce([kept]);
      removeSelection.mockResolvedValue(undefined);
      renderPage();

      await user.click(
        await screen.findByRole("checkbox", { name: "Select Fair 2026" }),
      );

      // Cancelling must leave the tick and the list alone.
      await user.click(
        screen.getByRole("button", { name: "Delete Fair 2026" }),
      );
      await user.click(
        within(await dialog()).getByRole("button", { name: "Cancel" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      expect(removeSelection).not.toHaveBeenCalled();
      expect(cardCheckbox("Fair 2026")).toBeChecked();

      // Confirming deletes and refetches: the row arrives from the server.
      await user.click(
        screen.getByRole("button", { name: "Delete Fair 2026" }),
      );
      const confirm = await dialog();
      expect(
        within(confirm).getByText(
          /artworks, their photos and the catalogue are untouched/i,
        ),
      ).toBeInTheDocument();
      await user.click(within(confirm).getByRole("button", { name: "Delete" }));

      await waitFor(() =>
        expect(removeSelection).toHaveBeenCalledWith(CATALOGUE_ID, "s1"),
      );
      expect(await screen.findByText("Selection deleted")).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument(),
      );
      expect(screen.getByText("Gallery shortlist")).toBeInTheDocument();
    });

    it("deletes the ticked cards together", async () => {
      const user = userEvent.setup();
      const kept = row({ id: "s3", name: "Gallery shortlist" });
      listSelections
        .mockResolvedValueOnce([
          row({ id: "s1", name: "Fair 2026" }),
          row({ id: "s2", name: "Winter show" }),
          kept,
        ])
        .mockResolvedValueOnce([kept]);
      removeSelection.mockResolvedValue(undefined);
      renderPage();

      await user.click(
        await screen.findByRole("button", { name: "Select all" }),
      );
      await user.click(
        screen.getByRole("button", { name: "Delete selected (3)" }),
      );
      await user.click(
        within(await dialog()).getByRole("button", { name: "Delete" }),
      );

      await waitFor(() => expect(removeSelection).toHaveBeenCalledTimes(3));
      expect(
        await screen.findByText(/3 selections were removed/i),
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument(),
      );
      expect(screen.getByText("Gallery shortlist")).toBeInTheDocument();
      expect(listSelections.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("the search", () => {
    const address = () => screen.getByTestId("address").textContent ?? "";
    const searchInput = () =>
      screen.getByRole("textbox", { name: "Search selections" });

    // Typing is only real once the pause passes: the debounce is the one
    // timer under test, so the fake clock is switched on for exactly that.
    const typeAndCommit = async (text: string) => {
      vi.useFakeTimers();
      try {
        fireEvent.change(searchInput(), { target: { value: text } });
        act(() => {
          vi.advanceTimersByTime(300);
        });
        // Let the navigation's read settle before the clock goes back.
        await Promise.resolve();
      } finally {
        vi.useRealTimers();
      }
    };

    const fair = () => row({ id: "s1", name: "Fair 2026" });
    const winter = () => row({ id: "s2", name: "Winter show" });
    const garcia = () => row({ id: "s3", name: "García shortlist" });

    it("commits a typed query to the address after the pause, as a replace", async () => {
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(query === "" ? [fair(), winter()] : [winter()]),
      );
      renderPage();
      await screen.findByRole("checkbox", { name: "Select Fair 2026" });

      vi.useFakeTimers();
      try {
        fireEvent.change(searchInput(), { target: { value: "  winter " } });
        // The draft shows at once; the address waits for the pause.
        expect(searchInput()).toHaveValue("  winter ");
        expect(address()).not.toContain("q=");
        act(() => {
          vi.advanceTimersByTime(299);
        });
        expect(address()).not.toContain("q=");
        act(() => {
          vi.advanceTimersByTime(1);
        });
      } finally {
        vi.useRealTimers();
      }

      await waitFor(() => expect(address()).toContain("?q=winter"));
      // A pause is not a Back step: the commit replaces the current entry.
      expect(screen.getByTestId("navigation-type").textContent).toBe("REPLACE");
      expect(listSelections).toHaveBeenLastCalledWith(CATALOGUE_ID, "winter");
      expect(searchInput()).toHaveValue("winter");
    });

    it("says Searching… while a load-time query's first answer is pending", async () => {
      // The address carries a query before the list has answered: the count is
      // not known and the Catalogue is not known to be empty, so the list says
      // it is searching rather than claiming zero.
      listSelections.mockImplementation(
        () => new Promise<SelectionPageRow[]>(() => undefined),
      );
      renderPage(`/manage/catalogue/${CATALOGUE_ID}/selections?q=winter`);

      expect(await screen.findByText("Searching…")).toBeInTheDocument();
    });

    it("reads the query from the address on load, so reload and a hand-edited query work", async () => {
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(query === "winter" ? [winter()] : [fair(), winter()]),
      );
      renderPage(`/manage/catalogue/${CATALOGUE_ID}/selections?q=winter`);

      expect(await screen.findByText("Winter show")).toBeInTheDocument();
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument();
      expect(searchInput()).toHaveValue("winter");
      expect(listSelections).toHaveBeenCalledWith(CATALOGUE_ID, "winter");
      // The canonical rewrite keeps the search rather than dropping it.
      await waitFor(() =>
        expect(address()).toBe(
          `/manage/catalogue/${CATALOGUE_SLUG}/selections?q=winter`,
        ),
      );
    });

    it("follows Back and Forward to the query each address carried", async () => {
      const user = userEvent.setup();
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(
          query === "winter"
            ? [winter()]
            : query === "fair"
              ? [fair()]
              : [fair(), winter()],
        ),
      );
      renderPage(`/manage/catalogue/${CATALOGUE_ID}/selections?q=fair`);
      expect(await screen.findByText("Fair 2026")).toBeInTheDocument();
      expect(screen.queryByText("Winter show")).not.toBeInTheDocument();

      // A route change the page did not type: the address is the source.
      await user.click(screen.getByRole("button", { name: "Go to winter" }));
      expect(await screen.findByText("Winter show")).toBeInTheDocument();
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(await screen.findByText("Fair 2026")).toBeInTheDocument();
      expect(screen.queryByText("Winter show")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Forward" }));
      expect(await screen.findByText("Winter show")).toBeInTheDocument();
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument();
    });

    it("counts the matches and keeps the selected suffix", async () => {
      const user = userEvent.setup();
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(query === "winter" ? [winter()] : [fair(), winter()]),
      );
      renderPage();
      await screen.findByRole("checkbox", { name: "Select Winter show" });

      await typeAndCommit("winter");
      expect(await screen.findByText(/Found 1 selection/)).toBeInTheDocument();

      await user.click(
        screen.getByRole("checkbox", { name: "Select Winter show" }),
      );
      expect(
        screen.getByText("Found 1 selection — 1 selected"),
      ).toBeInTheDocument();
    });

    it("keeps the rows on screen and says Updating results… while the next search runs", async () => {
      let resolveWinter: (rows: SelectionPageRow[]) => void = () => undefined;
      listSelections.mockImplementation((_catalogueId, query) => {
        if (query === "winter") {
          return new Promise<SelectionPageRow[]>((resolve) => {
            resolveWinter = resolve;
          });
        }
        return Promise.resolve([fair()]);
      });
      renderPage();
      await screen.findByText("Fair 2026");

      await typeAndCommit("winter");
      // The old rows stay under the read, and the list says it is updating.
      expect(screen.getByText("Updating results…")).toBeInTheDocument();
      expect(screen.getByText("Fair 2026")).toBeInTheDocument();

      await act(async () => {
        resolveWinter([winter()]);
        await Promise.resolve();
      });
      await screen.findByText("Winter show");
      expect(screen.queryByText("Updating results…")).not.toBeInTheDocument();
    });

    it("distinguishes no matches from an empty catalogue, and clears the search", async () => {
      // The first read answers with a row, the search with none, and the clear
      // with none again: the same empty answer reads differently by address.
      const answers: SelectionPageRow[][] = [[fair()], [], []];
      listSelections.mockImplementation(() =>
        Promise.resolve(answers.shift() ?? []),
      );
      renderPage();
      expect(await screen.findByText("Fair 2026")).toBeInTheDocument();

      await typeAndCommit("nope");
      expect(
        await screen.findByText("No selections match “nope”."),
      ).toBeInTheDocument();
      expect(screen.queryByText("No selections yet")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Create your first selection" }),
      ).not.toBeInTheDocument();

      // The input's X carries the same accessible name; scope to the panel.
      const panel = screen.getByText(
        "No selections match “nope”.",
      ).parentElement;
      await userEvent.click(
        within(panel as HTMLElement).getByRole("button", {
          name: "Clear search",
        }),
      );
      expect(await screen.findByText("No selections yet")).toBeInTheDocument();
      await waitFor(() => expect(address()).not.toContain("q="));
    });

    it("keeps the rows already shown when a search fails, and Retry re-reads", async () => {
      const user = userEvent.setup();
      let failWinter = true;
      listSelections.mockImplementation((_catalogueId, query) => {
        if (query === "winter" && failWinter) {
          return Promise.reject(new Error("offline"));
        }
        return Promise.resolve(query === "winter" ? [winter()] : [fair()]);
      });
      renderPage();
      await screen.findByText("Fair 2026");

      await typeAndCommit("winter");
      expect(
        await screen.findByText("Could not search the selections. Try again."),
      ).toBeInTheDocument();
      // The previous answer is not erased by the failure.
      expect(screen.getByText("Fair 2026")).toBeInTheDocument();

      failWinter = false;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Winter show")).toBeInTheDocument();
      expect(screen.queryByText("Fair 2026")).not.toBeInTheDocument();
    });

    it("discards a late answer to an older query", async () => {
      let resolveWinter: (rows: SelectionPageRow[]) => void = () => undefined;
      listSelections.mockImplementation((_catalogueId, query) => {
        if (query === "winter") {
          return new Promise<SelectionPageRow[]>((resolve) => {
            resolveWinter = resolve;
          });
        }
        if (query === "garcia") return Promise.resolve([garcia()]);
        return Promise.resolve([fair()]);
      });
      renderPage();
      await screen.findByText("Fair 2026");

      await typeAndCommit("winter");
      await typeAndCommit("garcia");
      expect(await screen.findByText("García shortlist")).toBeInTheDocument();

      // The older read answers after the newer one: its rows must not win.
      await act(async () => {
        resolveWinter([winter()]);
        await Promise.resolve();
      });
      expect(screen.getByText("García shortlist")).toBeInTheDocument();
      expect(screen.queryByText("Winter show")).not.toBeInTheDocument();
    });

    it("clears the ticks when a query commits, and A→B→A is a new transition", async () => {
      const user = userEvent.setup();
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(
          query === "winter"
            ? [winter()]
            : query === "fair"
              ? [fair()]
              : [fair(), winter()],
        ),
      );
      renderPage();
      await screen.findByRole("checkbox", { name: "Select Fair 2026" });
      await user.click(
        screen.getByRole("checkbox", { name: "Select Fair 2026" }),
      );
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();

      await typeAndCommit("winter");
      expect(await screen.findByText("Winter show")).toBeInTheDocument();
      expect(screen.queryByText(/selected/)).not.toBeInTheDocument();

      // B→A is not a return to A's old ticks: the token moved again.
      await typeAndCommit("fair");
      expect(await screen.findByText("Fair 2026")).toBeInTheDocument();
      expect(screen.queryByText(/selected/)).not.toBeInTheDocument();
    });

    it("refuses an over-cap query before sending it, with the cap's wording inline", async () => {
      listSelections.mockResolvedValue([fair()]);
      renderPage();
      await screen.findByText("Fair 2026");

      const elevenWords = Array.from(
        { length: 11 },
        (_, index) => `nope${index}`,
      ).join(" ");
      await typeAndCommit(elevenWords);

      expect(
        screen.getByText("Search is limited to 10 words"),
      ).toBeInTheDocument();
      // Only the initial no-search read reached the service.
      expect(listSelections).toHaveBeenCalledTimes(1);
      expect(listSelections).toHaveBeenCalledWith(CATALOGUE_ID, "");
      expect(address()).not.toContain("q=");
    });

    it("cancels a pending commit when the X clears the search", async () => {
      listSelections.mockResolvedValue([fair()]);
      renderPage();
      await screen.findByText("Fair 2026");

      vi.useFakeTimers();
      try {
        fireEvent.change(searchInput(), { target: { value: "winter" } });
        fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
        // The cancelled debounce must not put the query back a moment later.
        act(() => {
          vi.advanceTimersByTime(1000);
        });
      } finally {
        vi.useRealTimers();
      }

      expect(address()).not.toContain("q=");
      expect(searchInput()).toHaveValue("");
    });
  });

  describe("sorting and paging", () => {
    // Mantine's Select is a readonly combobox whose options live in a portal,
    // as the artworks suite reads it: open the menu, click the row by its
    // visible text, then read the value back off the input. The portal also
    // holds the per-page Select's sizes, so the sort rows are the ones that are
    // not page sizes.
    const PAGE_SIZES = ["25", "50"];
    const sortRows = () =>
      screen
        .queryAllByRole("option", { hidden: true })
        .filter((option) => !PAGE_SIZES.includes(option.textContent ?? ""));
    const options = (label: string) =>
      sortRows().filter((option) => option.textContent === label);
    const sortBox = () => screen.getByRole("combobox", { name: "Sort" });
    const perPageBox = () =>
      screen.getByRole("combobox", { name: "Selections per page" });
    const openSort = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(sortBox());
      await waitFor(() =>
        expect(sortBox().getAttribute("aria-expanded")).toBe("true"),
      );
    };
    const chooseSort = async (
      user: ReturnType<typeof userEvent.setup>,
      label: string,
    ) => {
      await openSort(user);
      await user.click(options(label)[0]);
      await waitFor(() => expect(sortBox()).toHaveValue(label));
    };
    const choosePerPage = async (
      user: ReturnType<typeof userEvent.setup>,
      size: string,
    ) => {
      await user.click(perPageBox());
      const option = await waitFor(() => {
        const found = screen
          .queryAllByRole("option", { hidden: true })
          .filter((row) => row.textContent === size);
        expect(found.length).toBeGreaterThan(0);
        return found[0];
      });
      await user.click(option);
      await waitFor(() => expect(perPageBox()).toHaveValue(size));
    };
    const cardNames = () =>
      screen
        .getAllByRole("listitem")
        .map(
          (item) =>
            within(item).getByRole("heading", { level: 2 }).textContent ?? "",
        );
    const tableNames = () => {
      const table = screen.getByRole("table");
      const rows = within(table).getAllByRole("row").slice(1);
      // The first cell is the row's selection checkbox; the name is next.
      return rows.map(
        (row) => within(row).getAllByRole("cell")[1].textContent ?? "",
      );
    };
    const pagerPage = (page: string) =>
      screen.queryByRole("button", { name: page });
    const numbered = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        row({
          id: `s${String(i + 1).padStart(2, "0")}`,
          name: `Selection ${String(i + 1).padStart(2, "0")}`,
          updatedAt: {
            seconds: Math.floor((Date.now() - i * 1000) / 1000),
            nanoseconds: 0,
          },
        }),
      );

    it("shows the one Sort select in both layouts, starting at Name A–Z", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue([
        row({ id: "s1", name: "Fair 2026" }),
        row({ id: "s2", name: "Winter show" }),
      ]);
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Fair 2026" });
      expect(sortBox()).toHaveValue("Name A–Z");
      expect(cardNames()).toEqual(["Fair 2026", "Winter show"]);

      // The Table has no sortable headers, so the same select is the one sort.
      await user.click(tableSegment());
      await tableShown();
      expect(sortBox()).toHaveValue("Name A–Z");
      expect(tableNames()).toEqual(["Fair 2026", "Winter show"]);
    });

    it("offers the four orderings and remembers the chosen one", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue([
        row({
          id: "b",
          name: "Blue Nude",
          updatedAt: { seconds: 10, nanoseconds: 0 },
        }),
        row({
          id: "a",
          name: "Apples",
          updatedAt: { seconds: 30, nanoseconds: 0 },
        }),
        row({
          id: "c",
          name: "Cypress",
          updatedAt: { seconds: 20, nanoseconds: 0 },
        }),
      ]);
      const { unmount } = renderPage();

      await screen.findByRole("checkbox", { name: "Select Apples" });
      expect(cardNames()).toEqual(["Apples", "Blue Nude", "Cypress"]);
      expect(sortBox()).toHaveValue("Name A–Z");

      // Every offered row, by the order choosing it produces: the four labels
      // each wired to their own sort, not copy over one order.
      await chooseSort(user, "Name Z–A");
      expect(cardNames()).toEqual(["Cypress", "Blue Nude", "Apples"]);
      await chooseSort(user, "Newest first");
      expect(cardNames()).toEqual(["Apples", "Cypress", "Blue Nude"]);
      await chooseSort(user, "Oldest first");
      expect(cardNames()).toEqual(["Blue Nude", "Cypress", "Apples"]);

      // The last choice is the remembered one, beside the remembered view.
      expect(
        JSON.parse(localStorage.getItem("arcula.userSettings") ?? "null"),
      ).toMatchObject({
        selectionsView: "grid",
        selectionsSort: "updated-asc",
      });

      // A remount reads it back rather than opening on Name A–Z again.
      unmount();
      renderPage();
      await screen.findByRole("checkbox", { name: "Select Blue Nude" });
      expect(sortBox()).toHaveValue("Oldest first");
      expect(cardNames()).toEqual(["Blue Nude", "Cypress", "Apples"]);
    });

    it("sorts the whole list before slicing the page, and counts all of it", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue(numbered(30));
      renderPage();

      // Page 1 of the default order: the first 25 names, and the count is the
      // whole list rather than the visible page.
      await screen.findByRole("checkbox", { name: "Select Selection 01" });
      expect(cardNames()).toHaveLength(25);
      expect(cardNames()[0]).toBe("Selection 01");
      expect(screen.getByText("30 selections")).toBeInTheDocument();

      // Descending name means page 1 starts at the last name: the order was
      // taken over the whole set, not over the 25 cards already on screen.
      await chooseSort(user, "Name Z–A");
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 30"));
      expect(cardNames()[0]).toBe("Selection 30");
      expect(cardNames()[24]).toBe("Selection 06");
    });

    it("returns to page 1 on a sort change and keeps the ticks", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue(numbered(30));
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Selection 01" });
      await user.click(pagerPage("2") as HTMLElement);
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 26"));

      // Tick a card that the new order will bring onto page 1.
      await user.click(
        screen.getByRole("checkbox", { name: "Select Selection 30" }),
      );
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();

      await chooseSort(user, "Name Z–A");
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 30"));
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();
      expect(
        screen.getByRole("checkbox", { name: "Select Selection 30" }),
      ).toBeChecked();
    });

    it("keeps the view, the sort and the ticks across a page change", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue(numbered(30));
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Selection 01" });
      await chooseSort(user, "Newest first");
      await user.click(
        screen.getByRole("checkbox", { name: "Select Selection 01" }),
      );

      await user.click(pagerPage("2") as HTMLElement);
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 26"));

      // The page moved; the Grid, the order and the tick did not.
      expect(gridSegment()).toBeChecked();
      expect(sortBox()).toHaveValue("Newest first");
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();
      expect(cardNames()[0]).toBe("Selection 26");

      // And the Table is the same page of the same order with the same tick.
      await user.click(tableSegment());
      await tableShown();
      expect(tableNames()[0]).toBe("Selection 26");
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();
    });

    it("offers 25 and 50 per page under both layouts, without a pager on one page", async () => {
      const user = userEvent.setup();
      listSelections.mockResolvedValue(numbered(30));
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Selection 01" });
      // The label the member reads beside the Select, and the default size.
      expect(screen.getByText("Selections per page")).toBeInTheDocument();
      expect(perPageBox()).toHaveValue("25");
      expect(cardNames()).toHaveLength(25);
      expect(pagerPage("1")).toBeInTheDocument();
      expect(pagerPage("2")).toBeInTheDocument();

      await choosePerPage(user, "50");
      await waitFor(() => expect(cardNames()).toHaveLength(30));
      // One page holds the list now: the per-page control stays, the pager goes.
      // Page 1 is the pager itself — with two pages it is one of its buttons.
      expect(pagerPage("1")).toBeNull();
      expect(pagerPage("2")).toBeNull();
      expect(perPageBox()).toHaveValue("50");

      // The Table keeps the same size and label in the datatable's own footer.
      // Its page-size control is the library's menu button rather than a
      // Select: the label is the footer's, and the size is the button's text.
      await user.click(tableSegment());
      await tableShown();
      expect(tableNames()).toHaveLength(30);
      expect(screen.getByText("Selections per page")).toBeInTheDocument();
      // The label's container is the footer; its class is the library's own
      // name, so the test finds it through the text a member reads.
      const footer = screen.getByText("Selections per page")
        .parentElement as HTMLElement;
      expect(within(footer).getByRole("button", { name: "50" })).toBeTruthy();
      expect(pagerPage("1")).toBeNull();
      expect(pagerPage("2")).toBeNull();

      // Going back to 25 makes the second page reachable again.
      await user.click(within(footer).getByRole("button", { name: "50" }));
      await user.click(await screen.findByRole("menuitem", { name: "25" }));
      await waitFor(() => expect(tableNames()).toHaveLength(25));
      expect(pagerPage("1")).toBeInTheDocument();
      expect(pagerPage("2")).toBeInTheDocument();
    });

    it("ignores a stored sort from a vocabulary it does not have", async () => {
      startInTable();
      localStorage.setItem(
        "arcula.userSettings",
        JSON.stringify({
          version: 1,
          selectionsView: "table",
          selectionsSort: "name-up",
        }),
      );
      listSelections.mockResolvedValue([
        row({ id: "s2", name: "Winter show" }),
        row({ id: "s1", name: "Fair 2026" }),
      ]);
      renderPage();

      await tableShown();
      expect(sortBox()).toHaveValue("Name A–Z");
      expect(tableNames()).toEqual(["Fair 2026", "Winter show"]);
    });

    it("returns to page 1 and clears the ticks when a search commits, keeping the sort", async () => {
      const user = userEvent.setup();
      listSelections.mockImplementation((_catalogueId, query) =>
        Promise.resolve(
          query === "" || query === "Selection" ? numbered(30) : [],
        ),
      );
      renderPage();

      await screen.findByRole("checkbox", { name: "Select Selection 01" });
      await user.click(pagerPage("2") as HTMLElement);
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 26"));
      await user.click(
        screen.getByRole("checkbox", { name: "Select Selection 30" }),
      );
      expect(screen.getByText(/1 selected/)).toBeInTheDocument();

      vi.useFakeTimers();
      try {
        fireEvent.change(
          screen.getByRole("textbox", { name: "Search selections" }),
          { target: { value: "Selection" } },
        );
        act(() => {
          vi.advanceTimersByTime(300);
        });
        await Promise.resolve();
      } finally {
        vi.useRealTimers();
      }

      // A query is a fresh view: page 1 and no ticks. The sort is not a view —
      // searching must not reorder the rows being read — so it survives.
      await waitFor(() => expect(cardNames()[0]).toBe("Selection 01"));
      expect(screen.queryByText(/selected/)).not.toBeInTheDocument();
      expect(sortBox()).toHaveValue("Name A–Z");
      expect(screen.getByText("Found 30 selections")).toBeInTheDocument();
    });
  });

  it("puts the Catalogue's slugged address in the bar once the name is known", async () => {
    renderPage(`/manage/catalogue/${CATALOGUE_ID}/selections`);

    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toBe(
        `/manage/catalogue/${CATALOGUE_SLUG}/selections`,
      ),
    );
  });
});
