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

import CataloguePdfBuilderPage from "@/components/pdf/builder/CataloguePdfBuilderPage";
import { CataloguePdfBuilderRoute } from "@/routePages";
import { AuthContext, type AuthContextType } from "@/auth/AuthProvider";
import {
  defaultPdfSettings,
  type Artwork,
  type Catalogue,
} from "@arcula/shared";

/**
 * The PDF builder at seam 3: a real page in a real data router, with React-PDF
 * stubbed to nothing. What is asserted is the draft machinery a member drives —
 * preview without a write, Save only when dirty, Reset, a failed Save keeping
 * the draft, and the unsaved-changes guard — never the renderer's output.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { getCatalogue, getCatalogueArtworks, putPdfSettings } = vi.hoisted(
  () => ({
    getCatalogue: vi.fn(),
    getCatalogueArtworks: vi.fn(),
    putPdfSettings: vi.fn(),
  }),
);

vi.mock("@/services/catalogueService", () => ({
  catalogueService: {
    getCatalogue: (...args: unknown[]) =>
      (getCatalogue as unknown as (...a: unknown[]) => unknown)(...args),
    putPdfSettings: (...args: unknown[]) =>
      (putPdfSettings as unknown as (...a: unknown[]) => unknown)(...args),
  },
}));

vi.mock("@/services/artworkService", () => ({
  artworkService: {
    getCatalogueArtworks: (...args: unknown[]) =>
      (getCatalogueArtworks as unknown as (...a: unknown[]) => unknown)(
        ...args,
      ),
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
const CANONICAL_PATH = `/manage/catalogue/${CATALOGUE_PARAM}/pdf`;

const catalogue: Catalogue = {
  id: CATALOGUE_ID,
  name: CATALOGUE_NAME,
  kind: "collection",
  userId: "u1",
  isPublic: true,
  description: "Works from the garden.",
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

const work = (id: string, overrides: Partial<Artwork> = {}): Artwork => ({
  id,
  userId: "u1",
  catalogueId: CATALOGUE_ID,
  title: id,
  artistName: "Ana",
  status: "published",
  photos: [],
  documents: [],
  ...overrides,
});

/** Mantine and `useMediaQuery` both go through this; desktop by default. */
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
    <CataloguePdfBuilderPage />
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
      { path: "/manage/catalogue/:catalogueId/pdf", element: <Harness /> },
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
  getCatalogueArtworks.mockResolvedValue([work("one")]);
  putPdfSettings.mockImplementation((_id: string, settings: unknown) =>
    Promise.resolve({
      pdfSettings: settings,
      updatedAt: { seconds: 1_700_000_000, nanoseconds: 0 },
    }),
  );
});

afterEach(cleanup);

describe("the builder's draft", () => {
  it("keeps the manage shell once the mounted page replaces the fallback", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/manage/catalogue/:catalogueId/pdf",
          element: <CataloguePdfBuilderRoute />,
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

  it("settles the address on the slug and keeps the search", async () => {
    const router = renderBuilder(
      `/manage/catalogue/${CATALOGUE_ID}/pdf?q=picasso`,
    );

    await screen.findByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(CANONICAL_PATH),
    );
    expect(router.state.location.search).toBe("?q=picasso");
  });

  it("starts from the saved settings and disables Save until dirty", async () => {
    getCatalogue.mockResolvedValue({
      ...catalogue,
      pdfSettings: { ...defaultPdfSettings("catalogue"), cover: false },
    });
    renderBuilder();

    expect(await screen.findByRole("button", { name: "Save" })).toBeDisabled();
    expect(coverSwitch()).not.toBeChecked();
  });

  it("previews a toggle without writing, then Save writes the whole object", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(preview()).toHaveAttribute("data-cover", "on");
    expect(saveButton()).toBeDisabled();

    await user.click(coverSwitch());

    // The draft is what previews; nothing reached the service.
    expect(coverSwitch()).not.toBeChecked();
    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    expect(await screen.findByTestId("pdf-rendering")).toBeInTheDocument();
    await waitFor(() => expect(preview()).toHaveAttribute("data-cover", "off"));

    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [id, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(id).toBe(CATALOGUE_ID);
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      cover: false,
    });

    expect(await screen.findByTestId("pdf-saved-at")).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("does not offer the Selection's Catalogue-name credit", async () => {
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(
      screen.queryByRole("switch", { name: /Catalogue's name/ }),
    ).toBeNull();
  });

  it("offers only the Catalogue orders and previews the chosen one without writing", async () => {
    getCatalogue.mockResolvedValue({
      ...catalogue,
      pdfSettings: { ...defaultPdfSettings("catalogue"), sort: "date-asc" },
    });
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    const sort = screen.getByRole("combobox", { name: "Sort order" });
    expect(sort).toHaveValue("Date of creation, oldest first");
    expect(preview()).toHaveAttribute("data-sort", "date-asc");

    await user.click(sort);
    expect(await screen.findAllByRole("option")).toHaveLength(4);
    await user.click(screen.getByRole("option", { name: /newest first/i }));

    // The draft is what previews; nothing reached the service.
    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(preview()).toHaveAttribute("data-sort", "date-desc"),
    );

    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [id, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(id).toBe(CATALOGUE_ID);
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      sort: "date-desc",
    });
  });

  it("offers Letter or A4 and contain or cover, previewing the draft without writing", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(screen.getByRole("radio", { name: /^letter/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^contain/i })).toBeChecked();
    expect(preview()).toHaveAttribute("data-page-size", "letter");
    expect(preview()).toHaveAttribute("data-crop", "contain");

    await user.click(screen.getByRole("radio", { name: /^a4/i }));
    await user.click(screen.getByRole("radio", { name: /^cover/i }));

    // The draft is what previews; nothing reached the service.
    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(preview()).toHaveAttribute("data-page-size", "a4"),
    );
    await waitFor(() =>
      expect(preview()).toHaveAttribute("data-crop", "cover"),
    );

    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [id, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(id).toBe(CATALOGUE_ID);
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      pageSize: "a4",
      crop: "cover",
    });
  });

  it("resets the draft to defaults without writing", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(coverSwitch());
    expect(coverSwitch()).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "Reset" }));

    expect(coverSwitch()).toBeChecked();
    expect(saveButton()).toBeDisabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
  });

  it("writes null when the draft is saved back at the defaults", async () => {
    getCatalogue.mockResolvedValue({
      ...catalogue,
      pdfSettings: { ...defaultPdfSettings("catalogue"), cover: false },
    });
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(coverSwitch()).toBeChecked();
    expect(saveButton()).toBeEnabled();

    await user.click(saveButton());

    await waitFor(() =>
      expect(putPdfSettings).toHaveBeenCalledWith(CATALOGUE_ID, null),
    );
  });

  it("keeps the draft and explains a failed Save", async () => {
    putPdfSettings.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(coverSwitch());
    await user.click(saveButton());

    // The failure surfaces as an alert; the draft itself is asserted below.
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    // The toggle and the preview are the draft's, so neither was undone.
    expect(coverSwitch()).not.toBeChecked();
    await waitFor(() => expect(preview()).toHaveAttribute("data-cover", "off"));
    expect(saveButton()).toBeEnabled();
  });

  it("shows the empty state when the document has nothing to print", async () => {
    getCatalogueArtworks.mockResolvedValue([]);
    renderBuilder();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(preview()).toBeInTheDocument();
  });
});

describe("the field options", () => {
  const fieldCheckbox = (name: string) =>
    screen.getByRole("checkbox", { name });
  const queryField = (name: string) => screen.queryByRole("checkbox", { name });

  /** A Collection declaring exactly the fields this suite needs. */
  const declaredCatalogue = {
    ...catalogue,
    artworkFields: {
      serie: true,
      medium: false,
      condition: true,
      currentValue: true,
    },
  } as Catalogue;

  it("lists exactly the fields the source Catalogue records", async () => {
    getCatalogue.mockResolvedValue(declaredCatalogue);
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });

    for (const label of [
      "Title",
      "Artist name",
      "Serie",
      "Date of creation",
      "Dimensions",
      "Acquisition date",
      "Acquisition price",
      "Place of origin",
      "Provenance",
      "Notes",
      "Condition",
      "Current price",
    ]) {
      expect(fieldCheckbox(label)).toBeInTheDocument();
    }
    for (const label of ["Medium", "Editions", "Availability"]) {
      expect(queryField(label)).toBeNull();
    }
    expect(screen.getAllByRole("checkbox")).toHaveLength(12);
  });

  it("locks Title and Artist name on", async () => {
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });

    expect(fieldCheckbox("Title")).toBeChecked();
    expect(fieldCheckbox("Title")).toBeDisabled();
    expect(fieldCheckbox("Artist name")).toBeChecked();
    expect(fieldCheckbox("Artist name")).toBeDisabled();
  });

  it("keeps money off until enabled, then warns that the public PDF carries it", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });

    expect(fieldCheckbox("Acquisition price")).not.toBeChecked();
    expect(screen.queryByTestId("pdf-price-warning")).toBeNull();

    await user.click(fieldCheckbox("Acquisition price"));

    expect(fieldCheckbox("Acquisition price")).toBeChecked();
    expect(await screen.findByTestId("pdf-price-warning")).toBeInTheDocument();

    await user.click(fieldCheckbox("Acquisition price"));
    expect(screen.queryByTestId("pdf-price-warning")).toBeNull();
  });

  it("warns for Current price as well as Acquisition price", async () => {
    getCatalogue.mockResolvedValue(declaredCatalogue);
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(fieldCheckbox("Current price"));

    expect(fieldCheckbox("Current price")).toBeChecked();
    expect(await screen.findByTestId("pdf-price-warning")).toBeInTheDocument();
  });

  it("stays quiet about prices on a private entity", async () => {
    getCatalogue.mockResolvedValue({ ...catalogue, isPublic: false });
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(fieldCheckbox("Acquisition price"));

    expect(fieldCheckbox("Acquisition price")).toBeChecked();
    expect(screen.queryByTestId("pdf-price-warning")).toBeNull();
  });

  it("previews an unticked field and saves the sparse hide", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(fieldCheckbox("Notes")).toBeChecked();
    await waitFor(() =>
      expect(preview()).toHaveAttribute(
        "data-fields",
        expect.stringContaining("notes"),
      ),
    );

    await user.click(fieldCheckbox("Notes"));

    expect(fieldCheckbox("Notes")).not.toBeChecked();
    expect(saveButton()).toBeEnabled();
    expect(putPdfSettings).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(preview()).not.toHaveAttribute(
        "data-fields",
        expect.stringContaining("notes"),
      ),
    );

    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      fields: { notes: false },
    });
  });

  it("removes an explicit hide when the field is ticked back on", async () => {
    getCatalogue.mockResolvedValue({
      ...catalogue,
      pdfSettings: {
        ...defaultPdfSettings("catalogue"),
        cover: false,
        fields: { notes: false },
      },
    });
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(fieldCheckbox("Notes")).not.toBeChecked();
    expect(saveButton()).toBeDisabled();

    await user.click(fieldCheckbox("Notes"));

    expect(fieldCheckbox("Notes")).toBeChecked();
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      cover: false,
      fields: {},
    });
  });

  it("preserves stored choices for fields the source currently disables", async () => {
    getCatalogue.mockResolvedValue({
      ...catalogue,
      pdfSettings: {
        ...defaultPdfSettings("catalogue"),
        fields: { condition: false, medium: false },
      },
    });
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    expect(queryField("Condition")).toBeNull();
    expect(fieldCheckbox("Medium")).not.toBeChecked();

    // A visible field changes; the hidden field's explicit choice is not the
    // panel's to drop, so the saved map keeps it.
    await user.click(fieldCheckbox("Medium"));
    await user.click(saveButton());

    await waitFor(() => expect(putPdfSettings).toHaveBeenCalledTimes(1));
    const [, payload] = putPdfSettings.mock.calls[0] as [string, unknown];
    expect(payload).toEqual({
      ...defaultPdfSettings("catalogue"),
      fields: { condition: false },
    });
  });
});

describe("the unsaved-changes guard", () => {
  it("blocks in-app navigation, and Stay keeps the draft", async () => {
    const user = userEvent.setup();
    const router = renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(coverSwitch());
    await user.click(screen.getByRole("button", { name: "Go elsewhere" }));

    expect(
      await screen.findByText("Leave without saving?"),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(CANONICAL_PATH);

    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(router.state.location.pathname).toBe(CANONICAL_PATH);
  });

  it("leaves when the member chooses to", async () => {
    const user = userEvent.setup();
    const router = renderBuilder();

    await screen.findByRole("button", { name: "Save" });
    await user.click(coverSwitch());
    await user.click(screen.getByRole("button", { name: "Go elsewhere" }));
    await user.click(await screen.findByRole("button", { name: "Leave" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/elsewhere"),
    );
  });

  it("warns before the tab closes only while dirty", async () => {
    const user = userEvent.setup();
    renderBuilder();

    await screen.findByRole("button", { name: "Save" });

    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await user.click(coverSwitch());

    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});

describe("the narrow layout", () => {
  it("puts the viewer above the options panel", async () => {
    installMatchMedia(true);
    renderBuilder();

    const viewer = await screen.findByTestId("pdf-builder-viewer");
    const panel = screen.getByTestId("pdf-builder-panel");

    await waitFor(() =>
      expect(
        viewer.compareDocumentPosition(panel) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy(),
    );
  });
});
