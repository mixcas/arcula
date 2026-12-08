import { vi } from "vitest";

/**
 * The `@react-pdf/renderer` surface the web suites stub.
 *
 * One stub so a change to how the app renders — `PDFViewer` to `pdf()`, a new
 * primitive — is a one-file edit instead of a hunt through every suite. The
 * `pdf` function is a shared mock: a test sets its implementation and asserts
 * the document element it was handed.
 *
 * Use it from a `vi.mock` factory:
 *
 *   vi.mock("@react-pdf/renderer", async () =>
 *     (await import("./helpers/pdfRendererStub")).pdfRendererStub,
 *   );
 */
const stub = () => null;

export const pdfMock = vi.fn();

export const pdfRendererStub = {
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
  pdf: pdfMock,
};
