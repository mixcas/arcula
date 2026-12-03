// The deterministic linker's rules, as pure fixtures: no database, storage or
// model. Each case names one rule from docs/specs/pdf-import.md and fails if
// that rule's line is broken (see the ticket report's mutation list).

import { describe, expect, it } from "vitest";
import type { PdfCandidate, PdfPageText } from "@arcula/shared";
import { linkCandidates } from "../src/pdfImport/link";

const candidate = (
  entryId: string,
  page: number,
  x: number,
  y: number,
  overrides: Partial<PdfCandidate> = {},
): PdfCandidate => ({
  entryId,
  name: `${entryId}.jpg`,
  page,
  bounds: { x, y, width: 200, height: 150 },
  width: 800,
  height: 600,
  fullPage: false,
  ...overrides,
});

const page = (
  number: number,
  lines: { text: string; x: number; y: number }[],
): PdfPageText => ({
  page: number,
  width: 1_000,
  height: 1_000,
  lines: lines.map((line) => ({
    text: line.text,
    x: line.x,
    y: line.y,
    width: 160,
    height: 20,
  })),
});

describe("deterministic photo linking", () => {
  it("assigns every candidate on a single-work page in reading order", () => {
    const assignments = linkCandidates(
      [{ title: "Study in Red", sourcePages: [1] }],
      [candidate("cLower", 1, 100, 600), candidate("cUpper", 1, 100, 100)],
      [page(1, [])],
    );
    expect(assignments).toEqual([["cUpper", "cLower"]]);
  });

  it("assigns a multi-work page's candidate to its nearest anchored row", () => {
    const assignments = linkCandidates(
      [
        { title: "Red Study", sourcePages: [2] },
        { title: "Blue Night", sourcePages: [2] },
      ],
      [candidate("redPhoto", 2, 100, 200), candidate("bluePhoto", 2, 100, 620)],
      [
        page(2, [
          { text: "Red Study, 1950", x: 100, y: 50 },
          { text: "Blue Night, 1952", x: 100, y: 800 },
        ]),
      ],
    );
    expect(assignments).toEqual([["redPhoto"], ["bluePhoto"]]);
  });

  it("leaves a candidate that ties between two captions in the tray", () => {
    const assignments = linkCandidates(
      [
        { title: "Red Study", sourcePages: [2] },
        { title: "Blue Night", sourcePages: [2] },
      ],
      [
        candidate("middle", 2, 100, 440, {
          bounds: { x: 100, y: 440, width: 200, height: 20 },
        }),
      ],
      [
        page(2, [
          { text: "Red Study, 1950", x: 100, y: 80 },
          { text: "Blue Night, 1952", x: 100, y: 800 },
        ]),
      ],
    );
    expect(assignments).toEqual([[], []]);
  });

  it("keeps full-page scans and logos out of auto-assignment", () => {
    const assignments = linkCandidates(
      [{ title: "Study in Red", sourcePages: [3] }],
      [
        candidate("scan", 3, 0, 0, { fullPage: true }),
        candidate("logo", 3, 100, 300, { pages: [3, 4, 5] }),
        candidate("photo", 3, 100, 600),
      ],
      [page(3, [])],
    );
    expect(assignments).toEqual([["photo"]]);
  });

  it("never assigns one candidate to two rows", () => {
    const assignments = linkCandidates(
      [
        { title: "Red Study", sourcePages: [4] },
        { title: "Blue Night", sourcePages: [4] },
      ],
      [
        candidate("redPhoto", 4, 100, 200),
        candidate("bluePhoto", 4, 100, 700),
        candidate("between", 4, 100, 450, {
          bounds: { x: 100, y: 450, width: 200, height: 20 },
        }),
      ],
      [
        page(4, [
          { text: "Red Study, 1950", x: 100, y: 50 },
          { text: "Blue Night, 1952", x: 100, y: 850 },
        ]),
      ],
    );
    const flat = assignments.flat();
    expect(new Set(flat).size).toBe(flat.length);
    expect(flat).toEqual(["redPhoto", "bluePhoto"]);
  });

  it("keeps a candidate whose nearest caption is not 1.5× closer than the runner-up", () => {
    const assignments = linkCandidates(
      [
        { title: "Red Study", sourcePages: [2] },
        { title: "Blue Night", sourcePages: [2] },
      ],
      [
        candidate("nearMiss", 2, 100, 440, {
          bounds: { x: 100, y: 440, width: 200, height: 20 },
        }),
      ],
      [
        page(2, [
          { text: "Red Study, 1950", x: 100, y: 80 },
          { text: "Blue Night, 1952", x: 100, y: 860 },
        ]),
      ],
    );
    // 340 px to the nearer caption, 400 px to the runner-up: under 1.5×.
    expect(assignments).toEqual([[], []]);
  });

  it("stops a single-work page at the ten-photo ceiling", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      candidate(`photo${String(index).padStart(2, "0")}`, 5, 100, index * 50),
    );
    const assignments = linkCandidates(
      [{ title: "Study in Red", sourcePages: [5] }],
      many,
      [page(5, [])],
    );
    expect(assignments[0]).toHaveLength(10);
    expect(assignments[0][0]).toBe("photo00");
    expect(assignments[0][9]).toBe("photo09");
  });

  it("adds the pages whose text names the row's title to its page set", () => {
    const assignments = linkCandidates(
      [{ title: "Sunset Field", sourcePages: [6] }],
      [candidate("sunset", 7, 100, 100)],
      [
        page(6, [{ text: "A blank facing page", x: 100, y: 100 }]),
        page(7, [{ text: "Sunset Field, oil on canvas", x: 100, y: 50 }]),
      ],
    );
    expect(assignments).toEqual([["sunset"]]);
  });
});
