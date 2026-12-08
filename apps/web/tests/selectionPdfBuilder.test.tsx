// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SelectionPdfBuilderPage from "@/components/pdf/builder/SelectionPdfBuilderPage";
import { SelectionPdfBuilderRoute } from "@/routePages";
import { AuthContext, type AuthContextType } from "@/auth/AuthProvider";
import {
  defaultPdfSettings,
  resolvePdfSettings,
  type Artwork,
  type Catalogue,
  type Selection,
} from "@arcula/shared";

/**
 * The Selection builder at seam 3: the Catalogue adapter's twin. What is
 * asserted is the Selection-specific wiring — both reads and the works read,
 * both slug segments, the Selection's own visibility and saved settings, the
 * Selection's sort vocabulary and its own write — never React-PDF's output.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { getCatalogue, getSelection, getWorks, putPdfSettings } = vi.hoisted(
  () => ({
    getCatalogue: vi.fn(),
    getSelection: vi.fn(),
    getWorks: vi.fn(),
    putPdfSettings: vi.fn(),
  }),
);

vi.mock("@/services/catalogueService", () => ({
  catalogueService: {
    getCatalogue: (...args: unknown[]) =>
      (getCatalogue as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

vi.mock("@/services/selectionService", () => ({
  selectionService: {
    get: (...args: unknown[]) =>
      (getSelection as unknown as (...a: unknown[]) => unknown)(...args),
    getWorks: (...args: unknown[]) =>
      (getWorks as unknown as (...a: unknown[]) => unknown)(...args),
    putPdfSettings: (...args: unknown[]) =>
      (putPdfSettings as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

// The renderer is a separate chunk and nothing here is about its output.
vi.mock("@react-pdf/renderer", () => {
  const stub = () => null;
  return {
    PDFViewer: stub,
    Document: stub,
    Image: stub,
    Page: stub,
    Text: stub,
    View: stub,
    StyleSheet: { create: (styles: unknown) => styles },
    Font: {
      register: vi.fn(),
      registerHyphenationCallback: vi.fn(),
    },
  };
});

// The canvas preview is pdf.js and a browser worker; these tests are about the
// draft machinery, not the painted page.
vi.mock("@/components/pdf/builder/PdfCanvasPreview", () => ({
  default: () => null,
}));

const CATALOGUE_ID = "CCCCCCCCCCCCCCCCCCCC";
const CATALOGUE_NAME = "Flores Solares";
const CATALOGUE_PARAM = "flores-solares-CCCCCCCCCCCCCCCCCCCC";
const SELECTION_ID = "SSSSSSSSSSSSSSSSSSSS";
const SELECTION_NAME = "Winter shortlist";
const SELECTION_PARAM = "winter-shortlist-SSSSSSSSSSSSSSSSSSSS";
const CANONICAL_PATH = `/manage/catalogue/${CATALOGUE_PARAM}/selection/${SELECTION_PARAM}/pdf`;

const catalogue: Catalogue = {
  id: CATALOGUE_ID,
  name: CATALOGUE_NAME,
  kind: "collection",
  userId: "u1",
  isPublic: true,
  artworkFields: { medium: true, serie: true, currentValue: true },
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

const selection = (overrides: Partial<Selection> = {}): Selection => ({
  id: SELECTION_ID,
  catalogueId: CATALOGUE_ID,
  name: SELECTION_NAME,
  description: "Six works for the winter salon.",
  isPublic: true,
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
  ...overrides,
});

const work = (
  id: string,
  status: "draft" | "published" = "published",
): Artwork => ({
  id,
  userId: "u1",
  catalogueId: CATALOGUE_ID,
  title: id,
  artistName: "Ana",
  status,
  photos: [],
  documents: [],
});

const installMatchMedia = (mobile: boolean) => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: mobile && query.includes("max-width"),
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

const LocationProbe: React.FC = () => {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}
      {location.search}
    </div>
  );
};

const NavigateProbe: React.FC = () => {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate("/elsewhere")}>
      Go elsewhere
    </button>
  );
};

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

const Harness: React.FC = () => (
  <>
    <LocationProbe />
    <NavigateProbe />
    <SelectionPdfBuilderPage />
  </>
);

const renderWithAuth = (router: ReturnType<typeof createMemoryRouter>) => {
  render(
    <MantineProvider env="test">
      <AuthContext.Provider value={auth}>
        <RouterProvider router={router} />
      </AuthContext.Provider>
    </MantineProvider>,
  );
};

const renderBuilder = (entry = CANONICAL_PATH) => {
  const router = createMemoryRouter(
    [
      {
        path: "/manage/catalogue/:catalogueId/selection/:selectionId/pdf",
        element: <Harness />,
      },
      { path: "/elsewhere", element: <div>Elsewhere</div> },
    ],
    { initialEntries: [entry] },
  );
  renderWithAuth(router);
  return router;
};

const saveButton = () => screen.getByRole("button", { name: "Save" });
const coverSwitch = () => screen.getByRole("switch", { name: /cover page/i });
const preview = () => screen.getByTestId("pdf-preview");

beforeEach(() => {
  vi.clearAllMocks();
  installMatchMedia(false);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getCatalogue.mockResolvedValue(catalogue);
  getSelection.mockResolvedValue(selection());
  getWorks.mockResolvedValue([work("draft", "draft"), work("published")]);
  putPdfSettings.mockImplementation(
    (_catalogueId: string, _selectionId: string, settings: unknown) =>
      Promise.resolve({
        pdfSettings: settings,
        updatedAt: { seconds: 1_700_000_000, nanoseconds: 0 },
      }),
  );
});

afterEach(cleanup);

describe("the Selection builder's reads and address", () => {
  it("keeps the manage shell once the mounted page replaces the fallback", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/manage/catalogue/:catalogueId/selection/:selectionId/pdf",
          element: <SelectionPdfBuilderRoute />,
        },
      ],
      { initialEntries: [CANONICAL_PATH] },
    );
    renderWithAuth(router);

    // Wait for the lazy page itself, not the route's loading fallback: the
    // mounted page must bring its own ManageLayout.
    expect(await screen.findByTestId("pdf-builder-panel")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("settles both slug segments and keeps the search", async () => {
    const router = renderBuilder(
      `/manage/catalogue/${CATALOGUE_ID}/selection/${SELECTION_ID}/pdf?q=picasso`,
    );

    await screen.findByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(CANONICAL_PATH),
    );
    expect(router.state.location.search).toBe("?q=picasso");
  });

  it("reads the Catalogue, then the Selection and its works", async () => {
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });

    expect(getCatalogue).toHaveBeenCalledWith(CATALOGUE_ID);
    expect(getSelection).toHaveBeenCalledWith(CATALOGUE_ID, SELECTION_ID);
    expect(getWorks).toHaveBeenCalledWith(SELECTION_ID);
    // The source Catalogue's fields bound the panel, not the Catalogue PDF's.
    expect(screen.getByRole("checkbox", { name: "Serie" })).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Current price" }),
    ).toBeInTheDocument();
  });

  it("offers the curator's order by default and saves the Selection's own settings", async () => {
    getSelection.mockResolvedValue(
      selection({
        pdfSettings: {
          ...defaultPdfSettings("selection"),
          cover: false,
        },
      }),
    );
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    const sort = screen.getByRole("combobox", { name: "Sort order" });
    expect(sort).toHaveValue("Selection's order");
    expect(coverSwitch()).not.toBeChecked();
    expect(saveButton()).toBeDisabled();
    expect(preview()).toHaveAttribute("data-sort", "position");

    await user.click(sort);
    expect(await screen.findAllByRole("option")).toHaveLength(5);
    await user.click(screen.getByRole("option", { name: /newest first/i }));
    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(preview()).toHaveAttribute("data-sort", "date-desc"),
    );

    await user.click(saveButton());
    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    expect(putPdfSettings).toHaveBeenCalledWith(CATALOGUE_ID, SELECTION_ID, {
      ...resolvePdfSettings("selection", null),
      cover: false,
      sort: "date-desc",
    });
  });

  it("credits the Catalogue's name when the Selection asks for it", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    const credit = screen.getByRole("switch", {
      name: /Catalogue's name/,
    });
    expect(credit).not.toBeChecked();
    expect(preview()).toHaveAttribute("data-catalogue-name", "");

    await user.click(screen.getByText("Catalogue's name"));

    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(preview()).toHaveAttribute("data-catalogue-name", CATALOGUE_NAME),
    );

    await user.click(saveButton());
    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [catalogueId, selectionId, payload] = putPdfSettings.mock
      .calls[0] as [string, string, unknown];
    expect(catalogueId).toBe(CATALOGUE_ID);
    expect(selectionId).toBe(SELECTION_ID);
    expect(payload).toMatchObject({ includeCatalogueName: true });
  });

  it("warns about prices because the Selection is public", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(screen.getByRole("checkbox", { name: "Current price" }));

    expect(await screen.findByTestId("pdf-price-warning")).toBeInTheDocument();
  });

  it("shows the empty state when the Selection has no works to print", async () => {
    getWorks.mockResolvedValue([]);
    renderBuilder();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(preview()).toBeInTheDocument();
  });
});

describe("the Selection builder's guard", () => {
  it("blocks in-app navigation while the draft is dirty", async () => {
    const user = userEvent.setup();
    const router = renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(coverSwitch());
    await user.click(screen.getByRole("button", { name: "Go elsewhere" }));

    expect(
      await screen.findByText("Leave without saving?"),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(CANONICAL_PATH);
  });
});
