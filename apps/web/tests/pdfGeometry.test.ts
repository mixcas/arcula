// The PDF's derived geometry, tier 1: page metrics from the page size, the
// deterministic line wrapping, the two-column metadata block, the metadata
// pagination and the grid capacity — all as pure data, no DOM, no react-pdf.
//
// Expected values come from `docs/specs/pdf-export.md` (the 54 pt margin,
// 12 pt / 16.27 pt body) and from arithmetic on the page size, never from the
// implementation's own constants being compared with themselves.

import { describe, expect, it } from "vitest";

import {
  artworkMetadata,
  continuationMetadataLineCapacity,
  imageBoxAbove,
  metadataBlock,
  metadataLines,
  paginateMetadataLines,
  pdfGridCapacity,
  pdfPageMetrics,
  photoMetadataLineCapacity,
  wrapPdfText,
  PDF_PHOTO_FLOOR,
} from "@/components/pdf/pdfGeometry";
import { ARTWORK_FIELD_KEYS, type Artwork } from "@arcula/shared";

const artwork = (overrides: Partial<Artwork> = {}): Artwork => ({
  id: "artwork-1",
  userId: "owner-1",
  catalogueId: "catalogue-1",
  title: "Untitled",
  artistName: "Unknown",
  photos: [],
  documents: [],
  ...overrides,
});

const allRows = ["title", "artistName", ...ARTWORK_FIELD_KEYS] as const;

const everyField = (): Partial<Artwork> => ({
  serie: "Rojo",
  dateOfCreation: "2024",
  medium: "Oil on canvas",
  dimensions: "100 × 80 cm",
  editions: "3/5",
  acquisitionDate: "2021-04-02",
  acquisitionPrice: "1.200 €",
  placeOfOrigin: "Madrid",
  provenance: "Galería Sur, 1998",
  notes: "Signed on the verso",
  condition: "Good",
  currentValue: "2.400 €",
  availability: "on-consignment",
});

describe("pdfPageMetrics", () => {
  it("derives Letter's numbers from the page size and the 54 pt margin", () => {
    const metrics = pdfPageMetrics("letter");

    expect(metrics).toMatchObject({
      pageSize: "letter",
      width: 612,
      height: 792,
      margin: 54,
      contentWidth: 504,
      bottom: 738,
      bodySize: 12,
      lineHeight: 16.27,
    });
    // Two columns with the 36 pt gutter: 504 = 234 + 36 + 234.
    expect(metrics.columnWidth).toBe(234);
  });

  it("derives A4's portrait number from its own size, not Letter's", () => {
    const a4 = pdfPageMetrics("a4");

    expect(a4.width).toBeCloseTo(595.28, 2);
    expect(a4.height).toBeCloseTo(841.89, 2);
    expect(a4.contentWidth).toBeCloseTo(487.28, 2);
    expect(a4.columnWidth).toBeCloseTo(225.64, 2);
    expect(a4.bottom).toBeCloseTo(787.89, 2);
    expect(a4.height).toBeGreaterThan(pdfPageMetrics("letter").height);
    expect(a4.width).toBeLessThan(pdfPageMetrics("letter").width);
  });
});

describe("wrapPdfText", () => {
  const metrics = pdfPageMetrics("letter");

  it("keeps a short value on one line", () => {
    expect(wrapPdfText("Oil on canvas", metrics.columnWidth, metrics)).toEqual([
      "Oil on canvas",
    ]);
  });

  it("breaks a long value on word boundaries within the column", () => {
    const value =
      "Provenance: acquired from the artist's estate in Madrid in the spring of 1998";

    const lines = wrapPdfText(value, metrics.columnWidth, metrics);

    expect(lines.length).toBeGreaterThan(1);
    // The 234 pt column at the documented 0.52 em average advance holds 37
    // characters of 12 pt type. That budget is arithmetic, not a re-run of the
    // wrapper's own measurement.
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(37);
    }
    expect(lines.join(" ")).toBe(value);
  });

  it("splits a single token longer than the column rather than overflowing", () => {
    const token = "a".repeat(80);

    const lines = wrapPdfText(token, metrics.columnWidth, metrics);

    expect(lines).toHaveLength(3);
    expect(lines.join("")).toBe(token);
  });

  it("answers no line for an empty value", () => {
    expect(wrapPdfText("   ", metrics.columnWidth, metrics)).toEqual([]);
  });
});

describe("artworkMetadata", () => {
  it("reads every row in registry order, Title and Artist Name leading", () => {
    const metadata = artworkMetadata(
      artwork({
        title: "Estudio en rojo",
        artistName: "María López",
        ...everyField(),
      }),
      allRows,
    );

    expect(metadata.map((field) => field.key)).toEqual([...allRows]);
    expect(metadata[0]).toEqual({ key: "title", value: "Estudio en rojo" });
    expect(metadata[1]).toEqual({ key: "artistName", value: "María López" });
  });

  it("prints money bare, exactly as recorded", () => {
    const metadata = artworkMetadata(
      artwork({ acquisitionPrice: "1.200 €", currentValue: "2.400 €" }),
      allRows,
    );

    expect(metadata).toContainEqual({
      key: "acquisitionPrice",
      value: "1.200 €",
    });
    expect(metadata).toContainEqual({ key: "currentValue", value: "2.400 €" });
  });

  it("prints availability's recorded state, not its slug", () => {
    const metadata = artworkMetadata(
      artwork({ availability: "on-consignment" }),
      allRows,
    );

    expect(metadata).toContainEqual({
      key: "availability",
      value: "On consignment",
    });
  });

  it("omits an absent, null or blank value without leaving a gap", () => {
    const metadata = artworkMetadata(
      artwork({ serie: "  ", medium: undefined, notes: "" }),
      allRows,
    );

    expect(metadata.map((field) => field.key)).not.toContain("serie");
    expect(metadata.map((field) => field.key)).not.toContain("medium");
    expect(metadata.map((field) => field.key)).not.toContain("notes");
  });

  it("follows the resolved rows it is given, not the whole registry", () => {
    const metadata = artworkMetadata(artwork(everyField()), [
      "title",
      "artistName",
      "medium",
      "notes",
    ]);

    expect(metadata.map((field) => field.key)).toEqual([
      "title",
      "artistName",
      "medium",
      "notes",
    ]);
  });
});

describe("metadataLines and metadataBlock", () => {
  const metrics = pdfPageMetrics("letter");

  const lineText = (lines: readonly { text: string }[]) =>
    lines.map((line) => line.text);

  it("wraps each row at the column width in registry order", () => {
    const lines = metadataLines(
      artworkMetadata(
        artwork({
          title: "Title",
          artistName: "Artist",
          medium: "Oil",
          notes: "A note",
        }),
        ["title", "artistName", "medium", "notes"],
      ),
      metrics,
      metrics.columnWidth,
    );

    expect(lineText(lines)).toEqual(["Title", "Artist", "Oil", "A note"]);
    // Title is the one emphasised row.
    expect(lines[0].emphasis).toBe("title");
    expect(lines[1].emphasis).toBe("body");
  });

  it("splits the block into two columns, Title and Artist Name leading left", () => {
    const lines = Array.from({ length: 10 }, (_, index) => ({
      text: `line ${index + 1}`,
      emphasis: "body" as const,
    }));

    const block = metadataBlock(lines, metrics);

    expect(lineText(block.columns[0])).toEqual([
      "line 1",
      "line 2",
      "line 3",
      "line 4",
      "line 5",
    ]);
    expect(lineText(block.columns[1])).toEqual([
      "line 6",
      "line 7",
      "line 8",
      "line 9",
      "line 10",
    ]);
    expect(block.lineCount).toBe(5);
    expect(block.height).toBeCloseTo(5 * 16.27, 5);
  });

  it("keeps both leading rows in the left column when there is nothing else", () => {
    const block = metadataBlock(
      [
        { text: "Title", emphasis: "title" },
        { text: "Artist", emphasis: "body" },
      ],
      metrics,
    );

    expect(lineText(block.columns[0])).toEqual(["Title", "Artist"]);
    expect(block.columns[1]).toEqual([]);
  });

  it("uses the taller column as the block's height", () => {
    const lines = Array.from({ length: 11 }, (_, index) => ({
      text: `line ${index + 1}`,
      emphasis: "body" as const,
    }));

    const block = metadataBlock(lines, metrics);

    // 6 left, 5 right: the left column decides the height.
    expect(block.columns[0]).toHaveLength(6);
    expect(block.columns[1]).toHaveLength(5);
    expect(block.height).toBeCloseTo(6 * 16.27, 5);
  });
});

describe("metadata pagination", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      text: `line ${index + 1}`,
      emphasis: "body" as const,
    }));

  it("puts what fits above the photo floor on the first page", () => {
    // Letter: 738 - (60 + 180 + 18) = 480 pt, at 16.27 pt a line = 29 lines.
    const metrics = pdfPageMetrics("letter");
    expect(photoMetadataLineCapacity(metrics)).toBe(29);

    const chunks = paginateMetadataLines(lines(40), [
      photoMetadataLineCapacity(metrics),
      continuationMetadataLineCapacity(metrics),
    ]);

    expect(chunks.map((chunk) => chunk.length)).toEqual([29, 11]);
  });

  it("continues a single over-long record across several pages, nothing lost", () => {
    const metrics = pdfPageMetrics("letter");
    // 41 lines is one more than a continuation page holds (678 / 16.27 = 41).
    expect(continuationMetadataLineCapacity(metrics)).toBe(41);

    const chunks = paginateMetadataLines(lines(100), [
      photoMetadataLineCapacity(metrics),
      continuationMetadataLineCapacity(metrics),
    ]);

    expect(chunks.map((chunk) => chunk.length)).toEqual([29, 41, 30]);
    expect(chunks.flat().map((line) => line.text)).toEqual(
      lines(100).map((line) => line.text),
    );
  });

  it("uses the last capacity for every continuation page", () => {
    const chunks = paginateMetadataLines(lines(5), [2, 2]);

    expect(chunks.map((chunk) => chunk.length)).toEqual([2, 2, 1]);
  });

  it("answers no page for no lines", () => {
    expect(paginateMetadataLines([], [29, 41])).toEqual([]);
  });
});

describe("the photo image area", () => {
  it("is the space between the photo top and the metadata, with the gap", () => {
    const metrics = pdfPageMetrics("letter");

    const box = imageBoxAbove(metrics, 400);

    expect(box).toEqual({ left: 54, top: 60, width: 504, height: 322 });
  });

  it("never starts below its floor when metadata fills the page", () => {
    const metrics = pdfPageMetrics("letter");
    // The paginated first page's tallest block: 29 lines.
    const metadataTop = metrics.bottom - 29 * metrics.lineHeight;

    const box = imageBoxAbove(metrics, metadataTop);

    expect(box.height).toBeGreaterThanOrEqual(PDF_PHOTO_FLOOR);
  });
});

describe("pdfGridCapacity", () => {
  const metrics = pdfPageMetrics("letter");
  const heightOf = (lines: number) => lines * metrics.lineHeight;

  it("holds the design's six works for a compact field set", () => {
    // Title, Artist Name and five one-line fields: nine lines.
    expect(pdfGridCapacity(metrics, heightOf(9))).toBe(6);
  });

  it("drops to four works when the field set needs most of a page", () => {
    // 16 lines = 260 pt: two rows of two fit the 658 pt column.
    expect(pdfGridCapacity(metrics, heightOf(16))).toBe(4);
  });

  it("drops to one work per page when a cell cannot share one", () => {
    expect(pdfGridCapacity(metrics, heightOf(45))).toBe(1);
  });

  it("never exceeds six and never answers zero", () => {
    expect(pdfGridCapacity(metrics, 0)).toBe(6);
    expect(pdfGridCapacity(metrics, heightOf(1000))).toBe(1);
  });

  it("is monotonic as the cell grows", () => {
    const capacities = [9, 16, 29, 45].map((lines) =>
      pdfGridCapacity(metrics, heightOf(lines)),
    );

    expect(capacities).toEqual([...capacities].sort((a, b) => b - a));
  });
});

describe("A4 geometry", () => {
  it("holds fewer characters per line than Letter after the same margin", () => {
    const letter = pdfPageMetrics("letter");
    const a4 = pdfPageMetrics("a4");
    const value =
      "A provenance note long enough to need wrapping at either column width";

    const letterLines = wrapPdfText(value, letter.columnWidth, letter);
    const a4Lines = wrapPdfText(value, a4.columnWidth, a4);

    expect(a4Lines.length).toBeGreaterThanOrEqual(letterLines.length);
  });

  it("fits more metadata lines above the floor than Letter does", () => {
    expect(photoMetadataLineCapacity(pdfPageMetrics("a4"))).toBeGreaterThan(
      photoMetadataLineCapacity(pdfPageMetrics("letter")),
    );
  });
});
