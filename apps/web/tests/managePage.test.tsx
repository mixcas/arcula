// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CatalogueCard from "@/components/manage/CatalogueCard";
import ManagePage from "@/components/manage/ManagePage";
import { catalogueSurface, kindColorVar } from "@/catalogueSurface";
import { mosaicGridStyle, mosaicLayout } from "@/mosaicLayout";
import { catalogueService } from "@/services/catalogueService";
import { invitationService } from "@/services/invitationService";
import {
  CATALOGUE_LIMITS,
  type CatalogueDashboardRead,
  type InvitationInboxEntry,
  type SessionUserRead,
} from "@arcula/shared";

/**
 * The dashboard: its cap reflection and its catalogue cards.
 *
 * Enforcement is the API's (409 limit-reached — pinned by
 * `catalogues.api.test.ts`); the cap tests here pin the reflection: the count
 * the UI shows, and that a capped button is a dead link, not a live one that
 * would land on a form the server refuses. The card tests pin the external
 * contract the member sees: one list item per catalogue, the manage link and
 * its slug, the two visitor-facing actions, the count copy, the
 * Collaborator-only role badge and the monogram fallback.
 */
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/catalogueService", () => ({
  catalogueService: { getUserCatalogues: vi.fn() },
}));

// The dashboard mounts the invitee's pending-offer list. Its own suite pins
// that card; here it only has to stay out of the catalogues assertions.
vi.mock("@/services/invitationService", () => ({
  invitationService: {
    getPendingInvitations: vi.fn(() => Promise.resolve([])),
    declinePendingInvitation: vi.fn(),
  },
}));

const authState = vi.hoisted(() => ({
  me: null as SessionUserRead | null,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    currentUser: {
      uid: "u1",
      email: "owner@example.test",
      emailVerified: false,
      displayName: "Owner",
    },
    me: authState.me,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

// Mantine resolves the colour scheme and responsive props through
// `matchMedia`, which jsdom has no implementation of. Answering `true` only
// for the empty query is what Chrome does, and it keeps responsive props
// from collapsing. The shared card grid asks for exactly the medium
// breakpoint — Mantine's `md`, 62em — so a wide stub answers only that query:
// a drift to another breakpoint cannot pass as the wide arrangement.
const stubViewport = (wide: boolean) => {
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

/* eslint-disable @typescript-eslint/unbound-method */
const getUserCatalogues = vi.mocked(catalogueService.getUserCatalogues);
const getPendingInvitations = vi.mocked(
  invitationService.getPendingInvitations,
);
/* eslint-enable @typescript-eslint/unbound-method */

const freeMe: SessionUserRead = {
  id: "u1",
  email: "owner@example.test",
  name: "Owner",
  image: null,
  emailVerified: false,
  firstName: "Owner",
  lastName: null,
  tier: "free",
  settings: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const catalogue: CatalogueDashboardRead = {
  id: "cccccccccccccccccccc",
  name: "Flores Solares",
  kind: "collection",
  userId: "u1",
  isPublic: true,
  role: "owner",
  artworkCount: 0,
  coverUrls: [],
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

/** A catalogue somebody else owns and shared with this account. */
const sharedCatalogue: CatalogueDashboardRead = {
  id: "dddddddddddddddddddd",
  name: "Estudio Compartido",
  kind: "collection",
  userId: "u2",
  isPublic: false,
  role: "collaborator",
  ownerName: "Sofía Lara",
  artworkCount: 0,
  coverUrls: [],
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

/** The member-only media route the API answers for one photo's `square_sm`
 *  variant. Distinct names keep the server's order visible in the DOM. */
const mediaUrl = (photo: string): string =>
  `/api/v1/media?key=artworks%2Fns%2Fffffffffffffffffffff%2Fwork%2Fphotos%2F${photo}_square_sm.webp`;

/** A catalogue whose recent live works have usable photos: the ordered array
 *  the card renders as a mosaic, newest first. */
const catalogueWithCovers = (...photos: string[]): CatalogueDashboardRead => ({
  ...catalogue,
  id: "ffffffffffffffffffff",
  name: "Con Portada",
  artworkCount: photos.length,
  coverUrls: photos.map(mediaUrl),
});

/** The grid the pure layout module prescribes for `tiles`: a page assertion
 *  names the count, and the module's tier-1 suite pins the CSS it produces. */
const expectedGrid = (tiles: number) => mosaicGridStyle(mosaicLayout(tiles));

/** `count` distinct owned catalogues, so an at-cap case can fill the cap. */
const ownedCatalogues = (count: number): CatalogueDashboardRead[] =>
  Array.from({ length: count }, (_, i) => ({
    ...catalogue,
    id: `owned-${i}`,
    name: `Owned ${i}`,
  }));

/** One offer addressed to this account, so the dashboard's invitation card
 *  has something to render above the catalogue list. */
const invitation: InvitationInboxEntry = {
  id: "iiiiiiiiiiiiiiiiiiii",
  catalogueId: "dddddddddddddddddddd",
  email: "owner@example.test",
  invitedByUserId: "u2",
  status: "pending",
  createdAt: { seconds: 1, nanoseconds: 0 },
  expiresAt: { seconds: 1790000000, nanoseconds: 0 },
  resolvedAt: null,
  catalogueName: "Estudio Compartido",
  inviterName: "Sofía Lara",
};

/** The router's own location, so a navigation can be asserted. */
const LocationProbe: React.FC = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
};

const renderPage = (catalogues: CatalogueDashboardRead[]) => {
  getUserCatalogues.mockResolvedValue(catalogues);
  return render(
    <MantineProvider>
      <MemoryRouter initialEntries={["/manage"]}>
        <LocationProbe />
        <Routes>
          <Route path="/manage" element={<ManagePage />} />
          <Route path="/manage/catalogue/new" element={<div />} />
        </Routes>
      </MemoryRouter>
    </MantineProvider>,
  );
};

/**
 * One card, mounted on its own so a test can hand it a second `coverUrls`
 * array without remounting — the same component instance a refreshed
 * dashboard list updates. The page suite's own fixtures are reused.
 */
const renderCard = (catalogue: CatalogueDashboardRead) => {
  const tree = (next: CatalogueDashboardRead) => (
    <MantineProvider>
      <MemoryRouter>
        <CatalogueCard catalogue={next} />
      </MemoryRouter>
    </MantineProvider>
  );
  const view = render(tree(catalogue));
  return {
    ...view,
    rerenderCard: (next: CatalogueDashboardRead) => view.rerender(tree(next)),
  };
};

/** The tiles actually painted, in DOM order. */
const mosaicTiles = (container: HTMLElement): HTMLImageElement[] =>
  Array.from(
    container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    ),
  );

/**
 * The New-catalogue control, per its state: below the cap it is a link
 * (role link, it navigates), at the cap it is a disabled button (role
 * button — a disabled anchor cannot exist, so the control changes kind).
 */
const newCatalogueLink = () =>
  screen.getByRole("link", { name: /new catalogue/i });
const newCatalogueButton = () =>
  screen.getByRole("button", { name: /new catalogue/i });

beforeEach(() => {
  authState.me = freeMe;
  // A phone-width window: the dashboard's default in every other suite here.
  stubViewport(false);
  getPendingInvitations.mockResolvedValue([]);
});

afterEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cleanup();
  vi.clearAllMocks();
});

describe("the dashboard's cap reflection", () => {
  it("offers the link below the cap, with the counter", async () => {
    renderPage([]);

    await waitFor(() =>
      expect(screen.getByText(/0 of 10 catalogues/i)).toBeInTheDocument(),
    );
    const link = newCatalogueLink();
    expect(link).toHaveAttribute("href", "/manage/catalogue/new");

    const user = userEvent.setup();
    await user.click(link);
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/manage/catalogue/new",
      ),
    );
  });

  it("shows the cap at the cap, and the control is a disabled button that goes nowhere", async () => {
    renderPage(ownedCatalogues(CATALOGUE_LIMITS.free));

    await waitFor(() =>
      expect(screen.getByText(/10 of 10 catalogues/i)).toBeInTheDocument(),
    );
    // The failure this test exists for is a control that looks capped but
    // still navigates to a form the server would refuse: a disabled anchor
    // is not a thing, so the at-cap control must be a real button — and
    // clicking it must not move the location.
    const button = newCatalogueButton();
    expect(button).toBeDisabled();
    expect(
      screen.queryByRole("link", { name: /new catalogue/i }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(button);
    expect(screen.getByTestId("location").textContent).toBe("/manage");
  });

  it("falls back to the free cap when the profile read has not landed", async () => {
    // The provider degrades a missing /me to null; the dashboard must fall
    // to the free limit — the same fallback the API's create check makes —
    // not to a blank counter or an always-open button.
    authState.me = null;
    renderPage([]);

    await waitFor(() =>
      expect(screen.getByText(/0 of 10 catalogues/i)).toBeInTheDocument(),
    );
    expect(newCatalogueLink()).toHaveAttribute("href", "/manage/catalogue/new");
  });

  it("counts owned catalogues only, so a shared row does not cap the account", async () => {
    // The failure this test exists for: a shared row counted as owned would
    // read "1 of 10" here, not "0 of 10".
    renderPage([sharedCatalogue]);

    await waitFor(() =>
      expect(screen.getByText(/0 of 10 catalogues/i)).toBeInTheDocument(),
    );
    expect(newCatalogueLink()).toHaveAttribute("href", "/manage/catalogue/new");
  });

  it("caps on the owned count even when shared rows are present", async () => {
    renderPage([...ownedCatalogues(CATALOGUE_LIMITS.free), sharedCatalogue]);

    await waitFor(() =>
      expect(screen.getByText(/10 of 10 catalogues/i)).toBeInTheDocument(),
    );
    expect(newCatalogueButton()).toBeDisabled();
  });
});

describe("the empty dashboard", () => {
  it("offers the first catalogue as a live link, beside the header's own button", async () => {
    renderPage([]);

    const cta = await screen.findByRole("link", {
      name: /create your first catalogue/i,
    });
    expect(cta).toHaveAttribute("href", "/manage/catalogue/new");
    // Two controls, two names: a screen reader can tell the empty state's
    // call to action from the header's "New catalogue".
    expect(newCatalogueLink()).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(cta);
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/manage/catalogue/new",
      ),
    );
  });

  it("drops the call to action once a catalogue exists", async () => {
    renderPage([catalogue]);

    await waitFor(() =>
      expect(screen.getByText("Flores Solares")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("link", { name: /create your first catalogue/i }),
    ).not.toBeInTheDocument();
  });
});

describe("the dashboard's catalogue grid", () => {
  it("lays the cards out in one column below the medium breakpoint", async () => {
    renderPage([catalogue, sharedCatalogue]);

    const list = await screen.findByRole("list");
    // One row per card on a phone: the shared grid's narrow arrangement.
    expect(list.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });

  it("takes two columns above the medium breakpoint, after mount", async () => {
    stubViewport(true);
    renderPage([catalogue, sharedCatalogue]);

    const list = await screen.findByRole("list");
    // The viewport is read after mount, so the first frame is one column and
    // the wide arrangement arrives with the effect: the same accepted trade
    // the artwork grid makes.
    await waitFor(() =>
      expect(list.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))"),
    );
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });

  it("gives a lone catalogue the full width even above the breakpoint", async () => {
    stubViewport(true);
    renderPage([catalogue]);

    const list = await screen.findByRole("list");
    // Two columns would leave the only card at half width; a lone card takes
    // the whole row at every viewport.
    await waitFor(() =>
      expect(list.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))"),
    );
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the header, the cap and the pending invitations above the grid", async () => {
    stubViewport(true);
    getPendingInvitations.mockResolvedValue([invitation]);
    // A full set of owned catalogues: the cap is reached, so the header's
    // control is the disabled button, and the grid still holds every card.
    renderPage(ownedCatalogues(CATALOGUE_LIMITS.free));

    expect(
      await screen.findByRole("heading", { level: 1, name: "My catalogues" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/10 of 10 catalogues/i)).toBeInTheDocument();
    expect(newCatalogueButton()).toBeDisabled();

    const invitations = await screen.findByTestId("pending-invitations");
    expect(
      within(invitations).getByText("Pending invitations"),
    ).toBeInTheDocument();
    expect(
      within(invitations).getByText("Estudio Compartido"),
    ).toBeInTheDocument();

    const list = screen.getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      CATALOGUE_LIMITS.free,
    );
  });

  it("leaves the empty state in place, with no grid to lay out", async () => {
    stubViewport(true);
    renderPage([]);

    expect(await screen.findByText("No catalogues yet")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /create your first catalogue/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("offers no view toggle, search, sort or paging", async () => {
    const { container } = renderPage([catalogue, sharedCatalogue]);
    await screen.findByRole("list");

    // The dashboard changes layout only: none of the Selections list's
    // controls may arrive with the shared grid. A view toggle is a radio
    // group, search and sort are form fields, and a pager is a nav or a pair
    // of page buttons; the dashboard must have none of them.
    expect(container.querySelector("input, select, textarea")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /next page|previous page/i }),
    ).toBeNull();
  });
});

describe("a catalogue card on the dashboard", () => {
  it("renders one list item per catalogue, each linked by its name to its manage page", async () => {
    renderPage([catalogue, sharedCatalogue]);

    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    // The hrefs are worked examples of the slug rule, not a call to the same
    // helper the component uses: a rename must move the navigation, and a
    // hardcoded address is the only assertion that notices.
    expect(
      screen.getByRole("link", { name: "Flores Solares" }),
    ).toHaveAttribute(
      "href",
      "/manage/catalogue/flores-solares-cccccccccccccccccccc",
    );
    expect(
      screen.getByRole("link", { name: "Estudio Compartido" }),
    ).toHaveAttribute(
      "href",
      "/manage/catalogue/estudio-compartido-dddddddddddddddddddd",
    );
  });

  it("steps the page heading and each card name down a semantic level", async () => {
    renderPage([catalogue]);

    expect(
      await screen.findByRole("heading", { level: 1, name: "My catalogues" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Flores Solares" }),
    ).toBeInTheDocument();
  });

  it("offers Web and Public PDF as separate new-tab links on every card", async () => {
    renderPage([catalogue, sharedCatalogue]);
    await screen.findByRole("heading", { level: 2, name: "Flores Solares" });

    const web = within(screen.getAllByRole("listitem")[0]).getByRole("link", {
      name: "Web",
    });
    expect(web).toHaveAttribute(
      "href",
      "/catalogue/flores-solares-cccccccccccccccccccc",
    );
    expect(web).toHaveAttribute("target", "_blank");
    expect(web).toHaveAttribute("rel", "noopener noreferrer");

    const pdf = within(screen.getAllByRole("listitem")[0]).getByRole("link", {
      name: "Public PDF",
    });
    expect(pdf).toHaveAttribute(
      "href",
      "/catalogue/flores-solares-cccccccccccccccccccc/pdf",
    );
    expect(pdf).toHaveAttribute("target", "_blank");
    expect(pdf).toHaveAttribute("rel", "noopener noreferrer");

    // A shared card behaves exactly like an owned one: same two actions.
    expect(
      within(screen.getAllByRole("listitem")[1]).getByRole("link", {
        name: "Web",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getAllByRole("listitem")[1]).getByRole("link", {
        name: "Public PDF",
      }),
    ).toBeInTheDocument();
  });

  it("puts the card link first in keyboard order, then Web, then Public PDF", async () => {
    renderPage([catalogue]);
    await screen.findByRole("heading", { level: 2, name: "Flores Solares" });

    const cardLinks = within(screen.getAllByRole("listitem")[0]).getAllByRole(
      "link",
    );
    expect(cardLinks.map((link) => link.textContent)).toEqual([
      "Flores Solares",
      "Web",
      "Public PDF",
    ]);
  });

  it("counts live artworks with the singular only for one", async () => {
    renderPage([
      { ...catalogue, artworkCount: 1 },
      { ...sharedCatalogue, artworkCount: 12 },
      {
        ...catalogue,
        id: "eeeeeeeeeeeeeeeeeeee",
        name: "Vacía",
        artworkCount: 0,
      },
    ]);

    expect(await screen.findByText("1 artwork")).toBeInTheDocument();
    expect(screen.getByText("12 artworks")).toBeInTheDocument();
    expect(screen.getByText("0 artworks")).toBeInTheDocument();
  });

  it("badges a shared card as Collaborator, with no Owner badge or owner name", async () => {
    renderPage([catalogue, sharedCatalogue]);

    await screen.findByRole("heading", {
      level: 2,
      name: "Estudio Compartido",
    });
    expect(screen.getByText("Collaborator")).toBeInTheDocument();
    expect(screen.queryByText("Owner")).not.toBeInTheDocument();
    expect(screen.queryByText("by Sofía Lara")).not.toBeInTheDocument();
  });

  it("lays the media column and copy column out as one horizontal row", async () => {
    renderPage([catalogue]);

    const card = await screen.findByRole("listitem");
    // Mantine's Card defaults to a vertical stack; the card opts into the
    // horizontal orientation its flex row depends on. The attribute is the
    // public hook the Card stylesheet reads, so this fails if the prop is
    // dropped even though jsdom does no layout.
    expect(card).toHaveAttribute("data-orientation", "horizontal");
  });

  it("shows the name's first character on a decorative panel when there is no cover", async () => {
    const { container } = renderPage([catalogue]);

    const monogram = await screen.findByText("F");
    expect(monogram.closest("[aria-hidden='true']")).not.toBeNull();
    // No cover means no mosaic and no image at all, not a broken one: the
    // reserved panel is the monogram itself.
    expect(screen.queryByTestId("catalogue-mosaic")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("uppercases the monogram's initial when the name starts in lower case", async () => {
    renderPage([{ ...catalogue, name: "flores solares" }]);

    // The monogram is a decoration of the name, not a quote of it: the first
    // character is drawn as a capital whatever case the name was saved in.
    expect(await screen.findByText("F")).toBeInTheDocument();
  });

  it("renders one tile for a single URL, filling the panel", async () => {
    const covered = catalogueWithCovers("only");
    const { container } = renderPage([covered]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(1);
    // The array is the server's order: the card paints what it receives.
    expect(tiles[0]).toHaveAttribute("src", covered.coverUrls[0]);
    // One URL is one cell, not half of a two-column layout with a hole.
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(1).gridTemplateColumns,
    );
  });

  it("splits two URLs into two equal columns, newest on the left", async () => {
    const covered = catalogueWithCovers("newest", "older");
    const { container } = renderPage([covered]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(2);
    expect(Array.from(tiles).map((tile) => tile.getAttribute("src"))).toEqual(
      covered.coverUrls,
    );
    // Two equal columns; neither tile spans, so both stay the same width.
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(2).gridTemplateColumns,
    );
    expect(tiles[0].style.gridRow).toBe("");
    expect(tiles[1].style.gridRow).toBe("");
  });

  it("puts the newest of three in a large left tile spanning both rows", async () => {
    const covered = catalogueWithCovers("newest", "second", "third");
    const { container } = renderPage([covered]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(3);
    expect(Array.from(tiles).map((tile) => tile.getAttribute("src"))).toEqual(
      covered.coverUrls,
    );
    // Two rows of equal height; the newest tile spans both and the other two
    // stack in the right column.
    // jsdom has no layout, so these structural tracks are the contract that
    // stops a square photo growing a cell and clipping the mosaic; the
    // browser check is the behavioural proof.
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(3).gridTemplateColumns,
    );
    expect(mosaic.style.gridTemplateRows).toBe(
      expectedGrid(3).gridTemplateRows,
    );
    expect(tiles[0].style.gridRow).toBe("span 2");
    expect(tiles[1].style.gridRow).toBe("");
    expect(tiles[2].style.gridRow).toBe("");
  });

  it("lays four URLs out as a 2x2 grid in reading order", async () => {
    const covered = catalogueWithCovers("newest", "second", "third", "oldest");
    const { container } = renderPage([covered]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(4);
    // DOM order is grid auto-placement order: top-left, top-right, bottom-left,
    // bottom-right — the newest URL first, never re-sorted.
    expect(Array.from(tiles).map((tile) => tile.getAttribute("src"))).toEqual(
      covered.coverUrls,
    );
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(4).gridTemplateColumns,
    );
    expect(mosaic.style.gridTemplateRows).toBe(
      expectedGrid(4).gridTemplateRows,
    );
    for (const tile of tiles) {
      expect(tile.style.gridRow).toBe("");
    }
  });

  it("sets a 2px gap on the mosaic grid", async () => {
    renderPage([catalogueWithCovers("a", "b", "c", "d")]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    expect(screen.getByTestId("catalogue-mosaic").style.gap).toBe("2px");
  });

  it("paints the panel's kind shade behind the grid, so the monogram cannot show through the gutter", async () => {
    renderPage([catalogueWithCovers("a", "b", "c", "d")]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    const panel = mosaic.closest<HTMLElement>("[aria-hidden='true']")!;
    // The gutter is a real 2px gap, so the grid must paint what the gap shows.
    // Pinned to the kind's shade-3 value, not to the panel's own style: one
    // shared constant is what keeps the fallback letter from appearing as a
    // sliver between tiles.
    const panelShade = kindColorVar(
      catalogueSurface("collection").kindColor,
      3,
    );
    expect(panel.style.background).toBe(panelShade);
    expect(mosaic.style.background).toBe(panelShade);
  });

  it("positions the mosaic absolutely inside the reserved panel", async () => {
    renderPage([catalogueWithCovers("a", "b", "c", "d")]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    // `absolute` against the reserved panel's own positioning is what keeps
    // the card from taking its height from the images as they arrive.
    expect(mosaic.style.position).toBe("absolute");
    expect(mosaic.style.inset).toBe("0px");
  });

  it("keeps the mosaic decorative and lazy-loads every tile", async () => {
    const covered = catalogueWithCovers("a", "b", "c");
    const { container } = renderPage([covered]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const mosaic = screen.getByTestId("catalogue-mosaic");
    // The mosaic lives inside the panel the card already marks decorative, so
    // a screen reader hears the card's name once and never an anonymous image.
    const decorativePanel = mosaic.closest("[aria-hidden='true']");
    expect(decorativePanel).not.toBeNull();
    // The monogram is still beneath the mosaic; the mosaic paints over it
    // rather than replacing the reserved panel.
    expect(
      within(decorativePanel as HTMLElement).getByText("C"),
    ).toBeInTheDocument();
    // No per-tile affordance: the whole card stays one navigation target.
    expect(decorativePanel!.querySelector("a, button")).toBeNull();

    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      expect(tile).toHaveAttribute("alt", "");
      expect(tile).toHaveAttribute("loading", "lazy");
      expect(tile).toHaveAttribute("decoding", "async");
    }
  });

  it("fills each tile's cell and crops it with object-fit", async () => {
    const { container } = renderPage([catalogueWithCovers("a", "b", "c")]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const tiles = container.querySelectorAll<HTMLImageElement>(
      "[data-testid='catalogue-mosaic'] img",
    );
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      // Every tile fills its cell and is cropped to it, so one rhythm holds
      // across sources of different shapes.
      expect(tile.style.width).toBe("100%");
      expect(tile.style.height).toBe("100%");
      expect(tile.style.objectFit).toBe("cover");
    }
  });
});

describe("a mosaic tile whose request fails", () => {
  it("leaves the rendered set and re-lays the survivors as three tiles, in order", () => {
    const covered = catalogueWithCovers("newest", "second", "third", "oldest");
    const { container } = renderCard(covered);
    expect(mosaicTiles(container)).toHaveLength(4);

    // Any tile can fail: here the top-right one. The three survivors keep
    // the order the server sent — dropping the tile must not re-sort.
    fireEvent.error(mosaicTiles(container)[1]);

    const tiles = mosaicTiles(container);
    expect(tiles.map((tile) => tile.getAttribute("src"))).toEqual([
      covered.coverUrls[0],
      covered.coverUrls[2],
      covered.coverUrls[3],
    ]);
    const mosaic = screen.getByTestId("catalogue-mosaic");
    // Three survivors are the three-tile arrangement, not a four-tile grid
    // with a hole: two rows, and the newest surviving tile spans both.
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(3).gridTemplateColumns,
    );
    expect(mosaic.style.gridTemplateRows).toBe(
      expectedGrid(3).gridTemplateRows,
    );
    expect(tiles[0].style.gridRow).toBe("span 2");
    expect(tiles[1].style.gridRow).toBe("");
    expect(tiles[2].style.gridRow).toBe("");
  });

  it("collapses three URLs to the two-column layout when one fails", () => {
    const covered = catalogueWithCovers("newest", "second", "third");
    const { container } = renderCard(covered);

    fireEvent.error(mosaicTiles(container)[2]);

    const tiles = mosaicTiles(container);
    expect(tiles.map((tile) => tile.getAttribute("src"))).toEqual([
      covered.coverUrls[0],
      covered.coverUrls[1],
    ]);
    const mosaic = screen.getByTestId("catalogue-mosaic");
    // Two survivors are two equal columns on one row; the three-tile span
    // must not survive the failed tile.
    expect(mosaic.style.gridTemplateColumns).toBe(
      expectedGrid(2).gridTemplateColumns,
    );
    expect(mosaic.style.gridTemplateRows).toBe(
      expectedGrid(2).gridTemplateRows,
    );
    expect(tiles[0].style.gridRow).toBe("");
    expect(tiles[1].style.gridRow).toBe("");
  });

  it("returns to the monogram when the only URL fails", () => {
    const { container } = renderCard(catalogueWithCovers("only"));

    fireEvent.error(mosaicTiles(container)[0]);

    expect(screen.queryByTestId("catalogue-mosaic")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    // The reserved panel is still the card's monogram, never empty.
    expect(screen.getByText("C")).toBeInTheDocument();
  });

  it("leaves the monogram as the whole panel when every URL fails", () => {
    const { container } = renderCard(catalogueWithCovers("first", "second"));

    fireEvent.error(mosaicTiles(container)[0]);
    fireEvent.error(mosaicTiles(container)[0]);

    expect(screen.queryByTestId("catalogue-mosaic")).toBeNull();
    // No broken-image glyph: the failed <img> elements are gone, not hidden.
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("C")).toBeInTheDocument();
  });

  it("paints a refreshed list carrying different URLs", () => {
    const before = catalogueWithCovers("old-newest", "old-older");
    const { container, rerenderCard } = renderCard(before);

    fireEvent.error(mosaicTiles(container)[0]);
    expect(mosaicTiles(container)).toHaveLength(1);

    // A new dashboard read answers a different set of works. The earlier
    // failure is keyed to its URL, so it must not hide these images: a single
    // "the mosaic broke" flag would leave the panel with only the monogram.
    const after = catalogueWithCovers("new-newest", "new-older", "new-oldest");
    rerenderCard(after);

    expect(
      mosaicTiles(container).map((tile) => tile.getAttribute("src")),
    ).toEqual(after.coverUrls);
    expect(screen.getByTestId("catalogue-mosaic").style.gridTemplateRows).toBe(
      expectedGrid(3).gridTemplateRows,
    );
  });
});
