import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  buildPdfTranscript,
  groupLines,
  stripRunningHeaders,
  type PdfPageLines,
  type PdfPageText,
} from "@/components/manage/import/pdf/transcript";

/**
 * The transcript rules, against real PDF bytes and against the pure fold.
 *
 * `pdfjs-dist` only supplies positioned text items here; every rule this file
 * asserts — reading order, column pipes, running-header stripping, page
 * markers — is our own code in `transcript.ts`. The fixture is committed (a
 * 2 kB hand-built four-page PDF) so the test never depends on the export
 * renderer or on pdf.js's version writing a file.
 *
 * PDF.js reports text in user space with its origin bottom-left, but the
 * transcript is viewport space — origin top-left, y growing down — so a caption
 * and an image placement box can be compared directly. The fixture adapter
 * below does the one conversion.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/pdf/archive-4-pages.pdf", import.meta.url),
);

const page = (
  items: PdfPageText["items"],
  overrides: Partial<PdfPageText> = {},
): PdfPageText => ({
  page: 1,
  width: 612,
  height: 792,
  items,
  ...overrides,
});

/** Parse the committed fixture with pdf.js in Node and return its items. */
const readFixture = async (): Promise<PdfPageText[]> => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(readFileSync(FIXTURE));
  const task = pdfjs.getDocument({
    data,
    disableWorker: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  });
  const document = await task.promise;
  try {
    const pages: PdfPageText[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const pdfPage = await document.getPage(number);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const content = await pdfPage.getTextContent();
      const items = [];
      for (const raw of content.items as Array<{
        str?: string;
        transform?: number[];
        width?: number;
        height?: number;
      }>) {
        if (typeof raw.str !== "string" || raw.str.trim() === "") continue;
        const transform = raw.transform ?? [];
        const height = raw.height ?? 0;
        items.push({
          str: raw.str,
          x: transform[4] ?? 0,
          // pdf.js's y is the baseline in bottom-left user space; the
          // transcript's y is the top of the line in a top-left viewport.
          y: viewport.height - (transform[5] ?? 0) - height,
          width: raw.width ?? 0,
          height,
        });
      }
      pages.push({
        page: number,
        width: viewport.width,
        height: viewport.height,
        items,
      });
    }
    return pages;
  } finally {
    await task.destroy();
  }
};

describe("the browser transcript", () => {
  it("keeps reading order, pipes table gaps, strips running heads and marks pages", async () => {
    const pages = await readFixture();

    expect(buildPdfTranscript(pages)).toBe(
      [
        "--- page 1 ---",
        "Alfredo Ramos",
        "Study in Red",
        "--- page 2 ---",
        "School of Paris",
        "Untitled",
        "--- page 3 ---",
        "Marta Cas",
        "Blue Nude",
        "--- page 4 ---",
        "Study in Red | 1985 | Oil on canvas",
        "Auction record",
      ].join("\n"),
    );
  });

  it("uses a pipe only for a column-sized gap", () => {
    const grouped = groupLines(
      page([
        { str: "A", x: 72, y: 92, width: 10, height: 12 },
        // 4pt later: a word space.
        { str: "B", x: 86, y: 92, width: 10, height: 12 },
        // 104pt later: a tabulated column.
        { str: "C", x: 200, y: 92, width: 10, height: 12 },
        { str: "D", x: 72, y: 132, width: 10, height: 12 },
      ]),
    );

    expect(grouped.lines.map((line) => line.text)).toEqual(["A B | C", "D"]);
  });

  it("keeps each grouped line's box in viewport coordinates", () => {
    const grouped = groupLines(
      page([
        { str: "A", x: 72, y: 100, width: 10, height: 12 },
        { str: "B", x: 90, y: 100, width: 20, height: 12 },
      ]),
    );

    expect(grouped.lines).toEqual([
      { text: "A B", x: 72, y: 100, width: 38, height: 12 },
    ]);
  });

  it("reads items out of document order by top edge, then by x", () => {
    const grouped = groupLines(
      page([
        { str: "second", x: 120, y: 92, width: 40, height: 12 },
        { str: "lower", x: 72, y: 132, width: 40, height: 12 },
        { str: "first", x: 72, y: 92, width: 40, height: 12 },
      ]),
    );

    expect(grouped.lines.map((line) => line.text)).toEqual([
      "first second",
      "lower",
    ]);
  });

  it("keeps repeated top text on a document too short to have running heads", () => {
    const twoPages: PdfPageLines[] = [
      {
        page: 1,
        width: 612,
        height: 792,
        lines: [
          { text: "Archive caption", x: 72, y: 42, width: 120, height: 12 },
          { text: "First work", x: 72, y: 192, width: 90, height: 12 },
        ],
      },
      {
        page: 2,
        width: 612,
        height: 792,
        lines: [
          { text: "Archive caption", x: 72, y: 42, width: 120, height: 12 },
          { text: "Second work", x: 72, y: 192, width: 90, height: 12 },
        ],
      },
    ];

    const kept = stripRunningHeaders(twoPages);
    expect(
      kept.flatMap((entry) => entry.lines.map((line) => line.text)),
    ).toEqual([
      "Archive caption",
      "First work",
      "Archive caption",
      "Second work",
    ]);
  });
});
