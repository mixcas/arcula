// The PDF import's shared contract, pure (tier 1).
//
// These are the caps and the request/read/model schemas the browser and the
// API both compile against. The load-bearing boundaries are the page and
// candidate ceilings (a job past either would read or store more than the
// product promises), the model's strict field set (an invented key has to
// fail so the worker's repair retry can correct it), the acquisition-date
// format (the model contract is strict, unlike the CSV normaliser), and the
// move-only photo rule (one staged candidate may not land on two works).

import { describe, expect, it } from "vitest";
import {
  MAX_PDF_IMPORT_BYTES,
  MAX_PDF_IMPORT_CANDIDATES,
  MAX_PDF_IMPORT_PAGES,
  MAX_ARTWORK_PHOTOS,
  pdfChunkSchema,
  pdfImportAnalyzeSchema,
  pdfImportConfirmSchema,
  pdfImportCreateSchema,
  pdfImportReadSchema,
  pdfImportStatusSchema,
  pdfModelOutputSchema,
  pdfScanRenderSchema,
} from "../src";

const candidate = {
  entryId: "cand000001",
  name: "plate.jpg",
  page: 1,
  bounds: { x: 10, y: 20, width: 300, height: 200 },
  width: 1200,
  height: 800,
  fullPage: false,
};

describe("pdfImportCreateSchema — POST …/import/pdf", () => {
  it("admits the page ceiling exactly and refuses one page more", () => {
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: MAX_PDF_IMPORT_PAGES,
      }).success,
    ).toBe(true);
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: MAX_PDF_IMPORT_PAGES + 1,
      }).success,
    ).toBe(false);
  });

  it("requires a positive file size at or under the source ceiling", () => {
    for (const fileSize of [0, -1, MAX_PDF_IMPORT_BYTES + 1]) {
      expect(
        pdfImportCreateSchema.safeParse({
          fileName: "catalogue.pdf",
          fileSize,
          pageCount: 1,
        }).success,
      ).toBe(false);
    }
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: MAX_PDF_IMPORT_BYTES,
        pageCount: 1,
      }).success,
    ).toBe(true);
  });

  it("refuses a zero-page PDF and a blank filename", () => {
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: 0,
      }).success,
    ).toBe(false);
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "   ",
        fileSize: 1024,
        pageCount: 1,
      }).success,
    ).toBe(false);
  });

  it("admits the candidate ceiling exactly and refuses one more", () => {
    const atCap = Array.from(
      { length: MAX_PDF_IMPORT_CANDIDATES },
      (_, index) => ({
        ...candidate,
        entryId: `cand${String(index).padStart(6, "0")}`,
      }),
    );
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: 1,
        candidates: atCap,
      }).success,
    ).toBe(true);
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: 1,
        candidates: [...atCap, { ...candidate, entryId: "oneTooMany" }],
      }).success,
    ).toBe(false);
  });

  it("is strict: an unknown key is a validation error", () => {
    expect(
      pdfImportCreateSchema.safeParse({
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: 1,
        sourcePdf: "never uploaded",
      }).success,
    ).toBe(false);
  });
});

describe("pdfImportAnalyzeSchema — POST …/analyze", () => {
  it("requires a transcript and caps the candidate list", () => {
    expect(pdfImportAnalyzeSchema.safeParse({ transcript: "" }).success).toBe(
      false,
    );
    expect(
      pdfImportAnalyzeSchema.safeParse({
        transcript: "--- page 1 ---\nA work",
        candidates: Array.from(
          { length: MAX_PDF_IMPORT_CANDIDATES + 1 },
          (_, index) => ({
            ...candidate,
            entryId: `cand${String(index).padStart(6, "0")}`,
          }),
        ),
      }).success,
    ).toBe(false);
  });
});

describe("pdfModelOutputSchema — the fixed extraction contract", () => {
  it("accepts the fourteen fields plus sourcePages", () => {
    expect(
      pdfModelOutputSchema.parse({
        artworks: [
          {
            artistName: "Ana Ruiz",
            title: "Study in Red",
            serie: "Rojo",
            editions: "3/10",
            condition: "Good, minor foxing",
            dateOfCreation: "circa 1950",
            medium: "Oil on canvas",
            dimensions: "50 × 40 cm",
            acquisitionDate: "2024-05-06",
            acquisitionPrice: "€1,200",
            currentValue: "€2,000",
            placeOfOrigin: "Madrid",
            provenance: "Private collection",
            notes: "Signed lower right",
            sourcePages: [1, 2],
          },
        ],
      }).artworks,
    ).toHaveLength(1);
  });

  it("admits an empty artwork: every key is optional", () => {
    expect(
      pdfModelOutputSchema.parse({ artworks: [{}] }).artworks,
    ).toHaveLength(1);
  });

  it("refuses an invented key so the repair retry can correct it", () => {
    expect(
      pdfModelOutputSchema.safeParse({
        artworks: [{ title: "Study", artistBio: "invented" }],
      }).success,
    ).toBe(false);
  });

  it("refuses null, blank and non-date acquisition values", () => {
    for (const acquisitionDate of [
      null,
      "",
      "2024",
      "06/05/2024",
      "2024-02-30",
    ]) {
      expect(
        pdfModelOutputSchema.safeParse({
          artworks: [{ title: "Study", acquisitionDate }],
        }).success,
      ).toBe(false);
    }
  });

  it("accepts an omitted acquisitionDate and a valid ISO day", () => {
    expect(
      pdfModelOutputSchema.safeParse({ artworks: [{ title: "Study" }] })
        .success,
    ).toBe(true);
    expect(
      pdfModelOutputSchema.safeParse({
        artworks: [{ title: "Study", acquisitionDate: "2024-05-06" }],
      }).success,
    ).toBe(true);
  });

  it("refuses a source page below the 1-based floor", () => {
    expect(
      pdfModelOutputSchema.safeParse({
        artworks: [{ title: "Study", sourcePages: [0] }],
      }).success,
    ).toBe(false);
  });
});

describe("the chunk and job statuses", () => {
  it("names the three chunk states and refuses an unknown one", () => {
    expect(
      pdfChunkSchema.parse({
        index: 0,
        fromPage: 1,
        toPage: 20,
        status: "pending",
      }).status,
    ).toBe("pending");
    expect(
      pdfChunkSchema.safeParse({
        index: 0,
        fromPage: 1,
        toPage: 20,
        status: "running",
      }).success,
    ).toBe(false);
  });

  it("names the seven lifecycle values and refuses an unknown one", () => {
    for (const status of [
      "uploading",
      "analyzing",
      "ready",
      "confirming",
      "imported",
      "failed",
      "discarded",
    ]) {
      expect(pdfImportStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(pdfImportStatusSchema.safeParse("done").success).toBe(false);
  });
});

describe("pdfScanRenderSchema — a textless page's staged image", () => {
  const scan = {
    entryId: "scan000001",
    page: 1,
    key: "staging/user/cat/job/scan000001.jpg",
    width: 1600,
    height: 1200,
  };

  it("accepts a minted id, a page in range and the staged key", () => {
    expect(pdfScanRenderSchema.parse(scan)).toEqual(scan);
  });

  it("refuses a missing key, a bad id and a page past the ceiling", () => {
    expect(pdfScanRenderSchema.safeParse({ ...scan, key: "" }).success).toBe(
      false,
    );
    expect(
      pdfScanRenderSchema.safeParse({ ...scan, entryId: "has-hyphen" }).success,
    ).toBe(false);
    expect(
      pdfScanRenderSchema.safeParse({
        ...scan,
        page: MAX_PDF_IMPORT_PAGES + 1,
      }).success,
    ).toBe(false);
  });
});

describe("pdfImportAnalyzeSchema — scanned page renders", () => {
  const scan = (page: number) => ({
    entryId: `scan${String(page).padStart(6, "0")}`,
    page,
    key: `staging/user/cat/job/scan${String(page).padStart(6, "0")}.jpg`,
    width: 1600,
    height: 1200,
  });

  it("defaults the scanned renders to an empty list", () => {
    expect(
      pdfImportAnalyzeSchema.parse({ transcript: "--- page 1 ---\nA work" })
        .scannedPageRenders,
    ).toEqual([]);
  });

  it("admits an empty transcript only when a page render stands in for it", () => {
    // A fully scanned document has no text at all; its pages are the input.
    expect(
      pdfImportAnalyzeSchema.safeParse({
        transcript: "",
        scannedPages: [1],
        scannedPageRenders: [scan(1)],
      }).success,
    ).toBe(true);
    // With nothing to read, the request is still refused.
    expect(pdfImportAnalyzeSchema.safeParse({ transcript: "" }).success).toBe(
      false,
    );
  });

  it("admits one render per page and refuses a page past the ceiling", () => {
    const atCap = Array.from({ length: MAX_PDF_IMPORT_PAGES }, (_, index) =>
      scan(index + 1),
    );
    expect(
      pdfImportAnalyzeSchema.safeParse({
        transcript: "--- page 1 ---\nA work",
        scannedPageRenders: atCap,
      }).success,
    ).toBe(true);
    expect(
      pdfImportAnalyzeSchema.safeParse({
        transcript: "--- page 1 ---\nA work",
        scannedPageRenders: [...atCap, scan(MAX_PDF_IMPORT_PAGES + 1)],
      }).success,
    ).toBe(false);
  });

  it("refuses a scan that reuses a candidate's entry id", () => {
    expect(
      pdfImportAnalyzeSchema.safeParse({
        transcript: "--- page 1 ---\nA work",
        candidates: [candidate],
        scannedPageRenders: [{ ...scan(1), entryId: candidate.entryId }],
      }).success,
    ).toBe(false);
  });
});

describe("pdfImportReadSchema", () => {
  it("parses a job document with absent optional facts as absent keys", () => {
    const parsed = pdfImportReadSchema.parse({
      id: "job0000001",
      catalogueId: "cat0000001",
      uploaderId: "acc0000001",
      fileName: "catalogue.pdf",
      fileSize: 1024,
      pageCount: 2,
      status: "ready",
      chunks: [{ index: 0, fromPage: 1, toPage: 2, status: "succeeded" }],
      candidates: [],
      createdAt: { seconds: 1, nanoseconds: 0 },
      updatedAt: { seconds: 2, nanoseconds: 0 },
      expiresAt: { seconds: 3, nanoseconds: 0 },
    });
    // The uploader is the one account fact on the wire, and it is required:
    // the browser rebuilds a staged candidate's key from it.
    expect(parsed.uploaderId).toBe("acc0000001");
    expect(parsed.result).toBeUndefined();
    expect(parsed.confirmProgress).toBeUndefined();
    expect(parsed.importedAt).toBeUndefined();
    expect(parsed.scans).toEqual([]);
    expect(parsed.fileSize).toBe(1024);
    expect(parsed.droppedCandidateCount).toBe(0);
  });

  it("keeps scanned renders out of the candidate list", () => {
    const parsed = pdfImportReadSchema.parse({
      id: "job0000001",
      catalogueId: "cat0000001",
      uploaderId: "acc0000001",
      fileName: "catalogue.pdf",
      fileSize: 1024,
      pageCount: 2,
      status: "ready",
      chunks: [{ index: 0, fromPage: 1, toPage: 2, status: "succeeded" }],
      candidates: [candidate],
      scans: [
        {
          entryId: "scan000001",
          page: 2,
          key: "staging/user/cat/job/scan000001.jpg",
          width: 1600,
          height: 1200,
        },
      ],
      createdAt: { seconds: 1, nanoseconds: 0 },
      updatedAt: { seconds: 2, nanoseconds: 0 },
      expiresAt: { seconds: 3, nanoseconds: 0 },
    });
    expect(parsed.candidates.map((entry) => entry.entryId)).toEqual([
      candidate.entryId,
    ]);
    expect(parsed.scans.map((scan) => scan.entryId)).toEqual(["scan000001"]);
  });

  it("refuses a job document without an uploader", () => {
    expect(
      pdfImportReadSchema.safeParse({
        id: "job0000001",
        catalogueId: "cat0000001",
        fileName: "catalogue.pdf",
        fileSize: 1024,
        pageCount: 2,
        status: "uploading",
        chunks: [],
        candidates: [],
        createdAt: { seconds: 1, nanoseconds: 0 },
        updatedAt: { seconds: 2, nanoseconds: 0 },
        expiresAt: { seconds: 3, nanoseconds: 0 },
      }).success,
    ).toBe(false);
  });
});

describe("pdfImportConfirmSchema — POST …/confirm", () => {
  const row = (rowId: string, entryIds: string[] = []) => ({
    rowId,
    title: "Study",
    artistName: "Ana Ruiz",
    photos: entryIds.map((entryId) => ({ entryId })),
  });

  it("validates each row against the same artwork schema as every save", () => {
    expect(
      pdfImportConfirmSchema.safeParse({ rows: [row("r1")] }).success,
    ).toBe(true);
    expect(
      pdfImportConfirmSchema.safeParse({
        rows: [{ ...row("r1"), title: "" }],
      }).success,
    ).toBe(false);
  });

  it("refuses the same staged photo on two rows", () => {
    expect(
      pdfImportConfirmSchema.safeParse({
        rows: [row("r1", ["cand000001"]), row("r2", ["cand000001"])],
      }).success,
    ).toBe(false);
  });

  it("refuses more photos on one row than an artwork may hold", () => {
    const tooMany = Array.from(
      { length: MAX_ARTWORK_PHOTOS + 1 },
      (_, index) => `cand${String(index).padStart(6, "0")}`,
    );
    expect(
      pdfImportConfirmSchema.safeParse({
        rows: [row("r1", tooMany)],
      }).success,
    ).toBe(false);
  });

  it("refuses an empty batch", () => {
    expect(pdfImportConfirmSchema.safeParse({ rows: [] }).success).toBe(false);
  });
});
