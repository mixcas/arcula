// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The canvas preview, tier 2: the pager and the whole-page fit are our
 * decisions, not React-PDF's. pdf.js and the document renderer are stubbed, so
 * what is asserted is the page we paint, the fit we compute and the page the
 * reader is on when a draft re-renders.
 */

const { getDocumentMock } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: getDocumentMock,
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "worker.js",
}));
vi.mock(
  "@react-pdf/renderer",
  async () => (await import("./helpers/pdfRendererStub")).pdfRendererStub,
);

import PdfCanvasPreview from "@/components/pdf/builder/PdfCanvasPreview";
import { PREVIEW_PAGE_PADDING } from "@/components/pdf/builder/pdfPreviewFit";
import { pdfMock } from "./helpers/pdfRendererStub";

const STAGE_WIDTH = 800;
const STAGE_HEIGHT = 600;
const LETTER = { width: 612, height: 792 };

// Mantine's provider resolves a colour scheme through matchMedia; jsdom has
// none. An empty query answers true, as Chrome does.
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

const fakePdf = (numPages = 3) => ({
  numPages,
  getPage: vi.fn((_pageNumber: number) =>
    Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({
        width: LETTER.width * scale,
        height: LETTER.height * scale,
      }),
      render: vi.fn(() => ({
        promise: Promise.resolve(),
        cancel: vi.fn(),
      })),
    }),
  ),
});

class ResizeObserverStub {
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  observe(): void {
    this.callback([], this);
  }

  unobserve(): void {
    // The preview never unobserves one element and keeps observing another.
  }

  disconnect(): void {
    // The component's cleanup; nothing is held here.
  }
}

const documentElement = () => <div data-testid="draft" />;

const renderPreview = (element: React.ReactElement = documentElement()) =>
  render(
    <MantineProvider>
      <PdfCanvasPreview documentElement={element} />
    </MantineProvider>,
  );

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => STAGE_WIDTH,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => STAGE_HEIGHT,
  });

  getDocumentMock.mockReturnValue({
    promise: Promise.resolve(fakePdf()),
    destroy: vi.fn(),
  });
  pdfMock.mockImplementation(() => ({
    toBlob: () => Promise.resolve(new Blob(["pdf"])),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("PdfCanvasPreview", () => {
  it("paints one page, fitted by the shorter axis inside the padding", async () => {
    renderPreview();

    const indicator = await screen.findByTestId("pdf-page-indicator");
    await waitFor(() => expect(indicator).toHaveTextContent("1 / 3"));

    const canvas = await screen.findByTestId("pdf-page");
    await waitFor(() =>
      expect(parseFloat(canvas.style.width)).toBeGreaterThan(0),
    );
    const scale = Math.min(
      (STAGE_WIDTH - PREVIEW_PAGE_PADDING * 2) / LETTER.width,
      (STAGE_HEIGHT - PREVIEW_PAGE_PADDING * 2) / LETTER.height,
    );
    expect(parseFloat(canvas.style.width)).toBeCloseTo(LETTER.width * scale, 1);
    expect(parseFloat(canvas.style.height)).toBeCloseTo(
      LETTER.height * scale,
      1,
    );
  });

  it("pages with the controls and disables them at the ends", async () => {
    const user = userEvent.setup();
    renderPreview();

    const indicator = await screen.findByTestId("pdf-page-indicator");
    await waitFor(() => expect(indicator).toHaveTextContent("1 / 3"));
    const previous = screen.getByRole("button", { name: "Previous page" });
    const next = screen.getByRole("button", { name: "Next page" });
    expect(previous).toBeDisabled();

    await user.click(next);
    await waitFor(() => expect(indicator).toHaveTextContent("2 / 3"));

    await user.click(next);
    await waitFor(() => expect(indicator).toHaveTextContent("3 / 3"));
    expect(next).toBeDisabled();

    await user.click(previous);
    await waitFor(() => expect(indicator).toHaveTextContent("2 / 3"));
  });

  it("keeps the current page when the draft re-renders", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPreview();

    await screen.findByTestId("pdf-page-indicator");
    await waitFor(() =>
      expect(screen.getByTestId("pdf-page-indicator")).toHaveTextContent(
        "1 / 3",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(screen.getByTestId("pdf-page-indicator")).toHaveTextContent(
        "2 / 3",
      ),
    );

    rerender(
      <MantineProvider>
        <PdfCanvasPreview documentElement={documentElement()} />
      </MantineProvider>,
    );

    await waitFor(() => expect(pdfMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("pdf-page-indicator")).toHaveTextContent(
        "2 / 3",
      ),
    );
  });
});
