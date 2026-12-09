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

import ManagePage from "@/components/manage/ManagePage";
import CatalogueCard from "@/components/manage/CatalogueCard";
import { catalogueService } from "@/services/catalogueService";
import {
  CATALOGUE_LIMITS,
  type CatalogueDashboardRead,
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

/* eslint-disable @typescript-eslint/unbound-method */
const getUserCatalogues = vi.mocked(catalogueService.getUserCatalogues);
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

/** A catalogue whose newest live works have usable photos: the member-only
 *  media routes the API answers, newest first. The card paints the first. */
const coveredCatalogue: CatalogueDashboardRead = {
  ...catalogue,
  id: "ffffffffffffffffffff",
  name: "Con Portada",
  artworkCount: 2,
  coverUrls: [
    "/api/v1/media?key=artworks%2Fns%2Fffffffffffffffffffff%2Fwork%2Fphotos%2Fnewest_square_sm.webp",
    "/api/v1/media?key=artworks%2Fns%2Fffffffffffffffffffff%2Fwork%2Fphotos%2Folder_square_sm.webp",
  ],
};

/** `count` distinct owned catalogues, so an at-cap case can fill the cap. */
const ownedCatalogues = (count: number): CatalogueDashboardRead[] =>
  Array.from({ length: count }, (_, i) => ({
    ...catalogue,
    id: `owned-${i}`,
    name: `Owned ${i}`,
  }));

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
    // No cover means no image at all, not a broken one: the reserved panel is
    // the monogram itself.
    expect(container.querySelector("img")).toBeNull();
  });

  it("paints the newest cover, the first URL, over the reserved monogram panel", async () => {
    const { container } = renderPage([coveredCatalogue]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const cover = container.querySelector("img");
    expect(cover).not.toBeNull();
    // The array is the server's order: the card paints the first entry, never
    // a re-sorted one.
    expect(cover).toHaveAttribute("src", coveredCatalogue.coverUrls[0]);
    // An empty alt makes the image decorative: the card's name already names
    // the destination, so a screen reader must not hear it twice.
    expect(cover).toHaveAttribute("alt", "");
    // The image fills the panel rather than sizing it, so it arrives without
    // shifting the card; `cover` is what keeps one rhythm across sources.
    expect(cover!.style.position).toBe("absolute");
    expect(cover!.style.objectFit).toBe("cover");
    expect(cover!.closest("[aria-hidden='true']")).not.toBeNull();
    // The monogram remains beneath the painted cover.
    expect(screen.getByText("C")).toBeInTheDocument();
  });

  it("hides a failed cover so the monogram stays visible and no glyph appears", async () => {
    const { container } = renderPage([coveredCatalogue]);
    await screen.findByRole("heading", { level: 2, name: "Con Portada" });

    const cover = container.querySelector("img")!;
    fireEvent.error(cover);

    // The broken <img> is removed from the DOM; the browser never has a
    // node left to draw its broken-image glyph into.
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("C")).toBeInTheDocument();
    expect(
      screen.getByText("C").closest("[aria-hidden='true']"),
    ).not.toBeNull();
  });

  it("paints a refreshed cover after an earlier URL failed", () => {
    const { container, rerender } = render(
      <MantineProvider>
        <MemoryRouter>
          <CatalogueCard catalogue={coveredCatalogue} />
        </MemoryRouter>
      </MantineProvider>,
    );

    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();

    // The same card receives a new URL — a refreshed list — and must not stay
    // on the monogram forever because the previous URL failed.
    const refreshed: CatalogueDashboardRead = {
      ...coveredCatalogue,
      coverUrls: ["/api/v1/media?key=refreshed_square_sm.webp"],
    };
    rerender(
      <MantineProvider>
        <MemoryRouter>
          <CatalogueCard catalogue={refreshed} />
        </MemoryRouter>
      </MantineProvider>,
    );

    const cover = container.querySelector("img");
    expect(cover).not.toBeNull();
    expect(cover).toHaveAttribute("src", refreshed.coverUrls[0]);
    expect(screen.getByText("C")).toBeInTheDocument();
    expect(
      screen.getByText("C").closest("[aria-hidden='true']"),
    ).not.toBeNull();
  });
});
