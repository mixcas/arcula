// @vitest-environment jsdom
import React, { StrictMode } from "react";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications } from "@mantine/notifications";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PDF_IMPORT_BYTES,
  pdfArtworkReviewValuesSchema,
  type Catalogue,
  type PdfCandidate,
  type PdfConfirmProgress,
  type PdfImportPresignResponse,
  type PdfImportRead,
  type PdfImportResult,
  type PdfScanRender,
} from "@arcula/shared";

import PdfImportPage from "@/components/manage/import/pdf/PdfImportPage";
import { PdfExtractError } from "@/components/manage/import/pdf/pdfProtocol";
import {
  extractPdf as extractPdfModule,
  type PdfExtraction,
} from "@/components/manage/import/pdf/pdfExtractClient";
import type { PdfScanUpload } from "@/components/manage/import/pdf/scanRender";
import { catalogueService } from "@/services/catalogueService";
import { pdfImportService } from "@/services/pdfImportService";

/**
 * The PDF import page end to end, against stubbed seams.
 *
 * The extractor, the job service and the catalogue read are the only things
 * mocked: what these tests pin is the page's own contract — the upfront
 * refusals before a job exists, the four-stage flow, live review validation,
 * the one confirm POST, and the progress the member reads. The PDF parser is
 * not under test here; `pdfTranscript.test.ts` covers the reading rules against
 * real bytes.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/catalogueService", () => ({
  catalogueService: { getCatalogue: vi.fn() },
}));

vi.mock("@/services/pdfImportService", () => ({
  pdfImportService: {
    create: vi.fn(),
    get: vi.fn(),
    presignCandidates: vi.fn(),
    stageCandidates: vi.fn(),
    stageScans: vi.fn(),
    analyze: vi.fn(),
    retry: vi.fn(),
    confirm: vi.fn(),
  },
}));

vi.mock("@/components/manage/import/pdf/pdfExtractClient", () => ({
  extractPdf: vi.fn(),
}));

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

Object.assign(URL, {
  createObjectURL: vi.fn(() => "blob:pdf-source"),
  revokeObjectURL: vi.fn(),
});

vi.spyOn(console, "error").mockImplementation(() => undefined);

/* eslint-disable @typescript-eslint/unbound-method */
const getCatalogue = vi.mocked(catalogueService.getCatalogue);
const createJob = vi.mocked(pdfImportService.create);
const getJob = vi.mocked(pdfImportService.get);
const stageCandidates = vi.mocked(pdfImportService.stageCandidates);
const stageScans = vi.mocked(pdfImportService.stageScans);
const analyzeJob = vi.mocked(pdfImportService.analyze);
const retryJob = vi.mocked(pdfImportService.retry);
const confirmJob = vi.mocked(pdfImportService.confirm);
const extractPdf = vi.mocked(extractPdfModule);
/* eslint-enable @typescript-eslint/unbound-method */

const CATALOGUE_ID = "c1";
const JOB_ID = "job0000001";
const CATALOGUE: Catalogue = {
  id: CATALOGUE_ID,
  name: "Casa",
  kind: "collection",
  userId: "u1",
  isPublic: false,
  role: "owner",
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
};

const stamp = { seconds: 1, nanoseconds: 0 };

const job = (overrides: Partial<PdfImportRead> = {}): PdfImportRead => ({
  id: JOB_ID,
  catalogueId: CATALOGUE_ID,
  uploaderId: "u1",
  fileName: "archive.pdf",
  pageCount: 4,
  status: "analyzing",
  chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
  candidates: [],
  scans: [],
  createdAt: stamp,
  updatedAt: stamp,
  expiresAt: { seconds: 90, nanoseconds: 0 },
  ...overrides,
});

const reviewRow = (
  rowId: string,
  values: Record<string, string>,
): PdfImportResult["rows"][number] => ({
  rowId,
  values: pdfArtworkReviewValuesSchema.parse(values),
});

const result = (
  rows: PdfImportResult["rows"],
  overrides: Partial<PdfImportResult> = {},
): PdfImportResult => ({
  rows,
  skippedFields: [],
  warnings: [],
  failedPageRanges: [],
  ...overrides,
});

const validRow = reviewRow("row-0", {
  title: "Study in Red",
  artistName: "Alfredo Ramos",
});

const brokenRow = reviewRow("row-1", {
  title: "Untitled",
  artistName: "",
});

/** One candidate, as the extraction produced it and the job stored it. */
const candidate = (
  entryId: string,
  page = 1,
  overrides: Partial<PdfCandidate> = {},
): PdfCandidate => ({
  entryId,
  name: `Photo ${entryId}`,
  page,
  pages: [page],
  bounds: { x: 72, y: 162, width: 200, height: 150 },
  width: 400,
  height: 300,
  fullPage: false,
  ...overrides,
});

/** A review row carrying the linker's or the member's photo order. */
const photoRow = (
  rowId: string,
  photos: string[],
  values: Record<string, string> = {
    title: "Study in Red",
    artistName: "Alfredo Ramos",
  },
): PdfImportResult["rows"][number] => ({
  ...reviewRow(rowId, values),
  photos,
});

/** One session presign target: the review thumbnail's proxy URL. */
const preview = (entryId: string): PdfImportPresignResponse[number] => ({
  entryId,
  variant: "square_sm",
  key: `staging/u1/${CATALOGUE_ID}/${JOB_ID}/${entryId}_square_sm.webp`,
  uploadUrl: "https://storage.example/put",
  method: "PUT",
  headers: {},
  url: `/api/v1/media?key=session-${entryId}`,
  expiresAt: "2030-01-01T00:00:00.000Z",
});

/** One textless page's staged render, as the job read returns it. */
const scan = (entryId: string, page: number): PdfScanRender => ({
  entryId,
  page,
  key: `staging/u1/${CATALOGUE_ID}/${JOB_ID}/${entryId}.jpg`,
  width: 1236,
  height: 1600,
});

const scanUpload = (entryId: string, page: number): PdfScanUpload => ({
  entryId,
  page,
  width: 1236,
  height: 1600,
  original: new Blob(["scan"], { type: "image/jpeg" }),
});

const readyScanJob = (
  rows: PdfImportResult["rows"],
  scans: PdfScanRender[],
  overrides: Partial<PdfImportResult> = {},
): PdfImportRead =>
  job({
    status: "ready",
    chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "succeeded" }],
    scans,
    result: result(rows, overrides),
  });

const failedJob = (rows: PdfImportResult["rows"], fromPage = 2) =>
  job({
    status: "ready",
    chunks: [
      { index: 0, fromPage: 1, toPage: 4, status: "succeeded" },
      { index: 1, fromPage, toPage: fromPage, status: "failed" },
    ],
    result: result(rows, {
      failedPageRanges: [{ fromPage, toPage: fromPage }],
    }),
  });

const readyPhotoJob = (
  rows: PdfImportResult["rows"],
  candidates: PdfCandidate[] = [],
): PdfImportRead =>
  job({
    status: "ready",
    chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "succeeded" }],
    candidates,
    result: result(rows),
  });

const readyJob = (rows = [validRow]) =>
  job({
    status: "ready",
    chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "succeeded" }],
    result: result(rows),
  });

const confirmingJob = (progress: PdfConfirmProgress): PdfImportRead =>
  job({ status: "confirming", chunks: [], confirmProgress: progress });

const importedJob = (progress: PdfConfirmProgress): PdfImportRead =>
  job({
    status: "imported",
    chunks: [],
    confirmProgress: progress,
    importedAt: stamp,
  });

const pdfFile = new File(["%PDF-1.4\n"], "archive.pdf", {
  type: "application/pdf",
});

const EXTRACTED_TRANSCRIPT = "--- page 1 ---\nStudy in Red | 1985";
const EXTRACTED_CANDIDATE = {
  entryId: "candidate1",
  name: "Photo 1",
  page: 1,
  pages: [1],
  bounds: { x: 72, y: 162, width: 200, height: 150 },
  width: 400,
  height: 300,
  fullPage: false,
};
const EXTRACTED_PAGE_TEXT = [
  {
    page: 1,
    width: 612,
    height: 792,
    lines: [
      { text: "Study in Red | 1985", x: 72, y: 74, width: 180, height: 18 },
    ],
  },
];

const extraction = (overrides: Partial<PdfExtraction> = {}): PdfExtraction => ({
  transcript: EXTRACTED_TRANSCRIPT,
  pageCount: 4,
  pageText: EXTRACTED_PAGE_TEXT,
  candidates: [EXTRACTED_CANDIDATE],
  uploads: [
    {
      candidate: EXTRACTED_CANDIDATE,
      original: new Blob(["photo"], { type: "image/jpeg" }),
      thumbnail: new Blob(["thumb"], { type: "image/webp" }),
    },
  ],
  scans: [],
  droppedCandidateCount: 0,
  scannedPages: [],
  ...overrides,
});

const LocationProbe: React.FC = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
};

const renderPage = (
  initialEntry = `/manage/catalogue/${CATALOGUE_ID}/import/pdf`,
  options: { strict?: boolean } = {},
) => {
  const tree = (
    <MantineProvider>
      <ModalsProvider>
        <Notifications />
        <MemoryRouter initialEntries={[initialEntry]}>
          <LocationProbe />
          <Routes>
            <Route
              path="/manage/catalogue/:catalogueId/import/pdf"
              element={<PdfImportPage />}
            />
            <Route
              path="/manage/catalogue/:catalogueId/import/pdf/:jobId"
              element={<PdfImportPage />}
            />
            <Route
              path="/manage/catalogue/:catalogueId"
              element={<div>catalogue page</div>}
            />
          </Routes>
        </MemoryRouter>
      </ModalsProvider>
    </MantineProvider>
  );
  return render(options.strict ? <StrictMode>{tree}</StrictMode> : tree);
};

const fileInput = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error("No file input rendered");
  return input;
};

const chooseFile = async (file: File) => {
  await userEvent.upload(fileInput(), file);
};

const next = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
};

const cell = (rowId: string, field: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(
    `[data-row-id="${rowId}"][data-field="${field}"]`,
  );
  if (element === null) {
    throw new Error(`No ${field} cell for ${rowId}`);
  }
  return element;
};

const editCell = async (rowId: string, field: string, value: string) => {
  const target = cell(rowId, field);
  const box =
    target.querySelector<HTMLElement>('[aria-label^="empty value"]') ??
    target.querySelector<HTMLElement>("[aria-label]");
  if (box === null) throw new Error(`No editable box in ${field}`);
  await userEvent.click(box);
  const input = screen.getByRole("textbox");
  await userEvent.clear(input);
  await userEvent.type(input, value);
  await userEvent.keyboard("{Enter}");
};

/** Stub the whole read pipeline and land on the review table. */
const readToReview = async (
  rows: PdfImportResult["rows"] = [validRow],
  chunks: PdfImportRead["chunks"] = [
    { index: 0, fromPage: 1, toPage: 4, status: "pending" },
  ],
  extracted: PdfExtraction = extraction(),
  ready: PdfImportRead = readyJob(rows),
  staged: PdfImportPresignResponse = [],
  stagedScans: PdfScanRender[] = [],
) => {
  extractPdf.mockResolvedValue(extracted);
  createJob.mockResolvedValue(job({ status: "uploading", chunks: [] }));
  stageCandidates.mockResolvedValue(staged);
  stageScans.mockResolvedValue(stagedScans);
  analyzeJob.mockResolvedValue(job({ status: "analyzing", chunks }));
  getJob.mockResolvedValue(ready);

  renderPage();
  await screen.findByText(/Being imported into/i);
  await chooseFile(pdfFile);
  await next();
};

/** Open a job the address already names, skipping the upload pipeline. */
const renderJob = async (ready: PdfImportRead) => {
  getJob.mockResolvedValue(ready);
  renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
  await screen.findByTestId("photos-cell-row-0");
};

const openTray = async (): Promise<HTMLElement> => {
  await userEvent.click(
    screen.getByRole("button", { name: /Unassigned photos/ }),
  );
  return await screen.findByRole("dialog", { name: /Unassigned photos/ });
};

const openPhotoManager = async (rowId: string): Promise<HTMLElement> => {
  const cell = screen.getByTestId(`photos-cell-${rowId}`);
  await userEvent.click(
    within(cell).getByRole("button", { name: /Manage photos/ }),
  );
  return await screen.findByRole("dialog", {
    name: /Photos on Row/,
  });
};

/**
 * Mantine menus render in a portal; the modal's focus trap marks anything
 * outside it hidden, so the items are searched including hidden nodes and
 * matched by their visible text.
 */
const chooseMenuItem = async (name: string): Promise<void> => {
  const item = await waitFor(() => {
    const found = screen
      .queryAllByRole("menuitem", { hidden: true })
      .find((entry) => entry.textContent === name);
    if (found === undefined) throw new Error(`No menu item "${name}"`);
    return found;
  });
  await userEvent.click(item);
};

beforeEach(() => {
  vi.clearAllMocks();
  getCatalogue.mockResolvedValue(CATALOGUE);
  getJob.mockResolvedValue(readyJob());
  stageCandidates.mockResolvedValue([]);
  stageScans.mockResolvedValue([]);
});

afterEach(cleanup);

describe("step one: the source PDF", () => {
  it("states where the document text goes and links the policy", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);

    const link = screen.getByRole("link", {
      name: /read openai’s privacy policy/i,
    });
    expect(link).toHaveAttribute(
      "href",
      "https://openai.com/policies/privacy-policy/",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("refuses a file over 350 MB before anything is read", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);

    const oversized = new File(["%PDF-1.4"], "huge.pdf", {
      type: "application/pdf",
    });
    Object.defineProperty(oversized, "size", {
      value: MAX_PDF_IMPORT_BYTES + 1,
    });
    await chooseFile(oversized);

    expect(await screen.findByText(/larger than 350 MB/i)).toBeInTheDocument();
    expect(extractPdf).not.toHaveBeenCalled();
    expect(createJob).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("refuses a file that is not a PDF", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);

    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["notes"], "notes.txt", { type: "text/plain" })],
      },
    });

    expect(await screen.findByText(/not a PDF/i)).toBeInTheDocument();
    expect(extractPdf).not.toHaveBeenCalled();
  });

  it("refuses a PDF over 150 pages before a job exists", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);
    extractPdf.mockRejectedValue(
      new PdfExtractError("too-many-pages", "too many", 151),
    );

    await chooseFile(pdfFile);
    await next();

    expect(
      await screen.findByText(/This PDF has 151 pages/i),
    ).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
    expect(analyzeJob).not.toHaveBeenCalled();
    expect(screen.getByTestId("location").textContent).toBe(
      `/manage/catalogue/casa-${CATALOGUE_ID}/import/pdf`,
    );
  });
});

describe("the read step", () => {
  it("shows browser progress, then the server's page range", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);

    createJob.mockResolvedValue(job({ status: "uploading", chunks: [] }));
    analyzeJob.mockResolvedValue(
      job({
        status: "analyzing",
        chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
      }),
    );
    let resolveExtraction!: (value: PdfExtraction) => void;
    extractPdf.mockImplementation(
      (_file, onProgress) =>
        new Promise((resolve) => {
          resolveExtraction = resolve;
          onProgress?.({ page: 1, pageCount: 4, candidates: 2 });
        }),
    );

    await chooseFile(pdfFile);
    await next();

    expect(
      await screen.findByText(/Reading page 1 of 4 · 2 candidate photos…/),
    ).toBeInTheDocument();

    resolveExtraction(extraction());

    expect(
      await screen.findByText(/Reading details: pages 1–4 of 4…/),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /Confirm 1 artwork/ }),
    ).toBe(screen.getByRole("button", { name: /Confirm 1 artwork/ }));
  });

  it("sends the transcript, candidate metadata and page text, never the source PDF", async () => {
    await readToReview();
    await screen.findByRole("button", { name: /Confirm 1 artwork/ });

    expect(createJob).toHaveBeenCalledTimes(1);
    expect(createJob).toHaveBeenCalledWith(CATALOGUE_ID, {
      fileName: "archive.pdf",
      pageCount: 4,
    });
    expect(stageCandidates).toHaveBeenCalledTimes(1);
    const stagedUploads = stageCandidates.mock.calls[0]?.[2];
    expect(stagedUploads).toHaveLength(1);
    expect(stagedUploads?.[0]?.candidate).toEqual(EXTRACTED_CANDIDATE);
    expect(analyzeJob).toHaveBeenCalledTimes(1);
    expect(analyzeJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID, {
      transcript: EXTRACTED_TRANSCRIPT,
      candidates: [EXTRACTED_CANDIDATE],
      pageText: EXTRACTED_PAGE_TEXT,
      scannedPages: [],
      scannedPageRenders: [],
    });

    const bodies = JSON.stringify([
      createJob.mock.calls[0]?.[1],
      analyzeJob.mock.calls[0]?.[2],
      stagedUploads?.map((upload) => upload.candidate),
    ]);
    expect(bodies).not.toContain("%PDF");
    expect(bodies).not.toContain("archive.pdf%");
  });
});

describe("scanned pages", () => {
  it("stages each render and sends it with the scanned pages, never as a candidate", async () => {
    const renders = [scan("scan1", 2)];

    await readToReview(
      [validRow],
      undefined,
      extraction({
        scans: [scanUpload("scan1", 2)],
        scannedPages: [2],
      }),
      readyScanJob([validRow], renders),
      [],
      renders,
    );
    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    expect(stageScans).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID, [
      expect.objectContaining({ entryId: "scan1", page: 2 }),
    ]);
    expect(analyzeJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID, {
      transcript: EXTRACTED_TRANSCRIPT,
      candidates: [EXTRACTED_CANDIDATE],
      pageText: EXTRACTED_PAGE_TEXT,
      scannedPages: [2],
      scannedPageRenders: renders,
    });
    // The scan shares no entry id with the candidate population.
    const stagedCandidates = stageCandidates.mock.calls[0]?.[2] ?? [];
    expect(
      stagedCandidates.some((upload) => upload.candidate.entryId === "scan1"),
    ).toBe(false);
  });

  it("names the scanned pages and keeps the batch unblocked", async () => {
    await renderJob(
      readyScanJob(
        [validRow],
        [scan("s2", 2), scan("s3", 3), scan("s4", 4), scan("s7", 7)],
      ),
    );

    expect(
      await screen.findByText(
        "Pages 2–4 and 7 were read as images, so their works may need a closer check.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
  });

  it("moves a scan from the tray into a row and confirms its entry id", async () => {
    const rows = [photoRow("row-0", [])];
    await renderJob(readyScanJob(rows, [scan("scan1", 4)]));

    const tray = await openTray();
    const item = within(tray).getByTestId("tray-photo-scan1");
    expect(within(item).getByText("Page 4 scan")).toBeInTheDocument();
    expect(
      within(item).getByRole("img", { name: "Page 4 scan" }),
    ).toHaveAttribute(
      "src",
      `/api/v1/media?key=${encodeURIComponent(
        `staging/u1/${CATALOGUE_ID}/${JOB_ID}/scan1.jpg`,
      )}`,
    );

    await userEvent.click(
      within(tray).getByRole("button", {
        name: "Move Page 4 scan to an artwork",
      }),
    );
    await chooseMenuItem("Move to Row 1: Study in Red");

    const cell = screen.getByTestId("photos-cell-row-0");
    expect(within(cell).getByTestId("photo-scan1")).toBeInTheDocument();
    expect(screen.getByTestId("photo-count-row-0")).toHaveTextContent(
      "1 of 10",
    );
    expect(screen.queryByTestId("tray-photo-scan1")).not.toBeInTheDocument();

    confirmJob.mockResolvedValue(
      importedJob({ completed: 1, total: 1, inserted: 1, rejected: 0 }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    );
    await screen.findByText("1 artwork imported");

    expect(confirmJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID, [
      expect.objectContaining({
        rowId: "row-0",
        photos: [{ entryId: "scan1" }],
      }),
    ]);
  });
});

describe("retrying failed pages", () => {
  it("calls the retry route, disables the button and refreshes rows from the job", async () => {
    const initial = failedJob([validRow]);
    await renderJob(initial);
    expect(
      await screen.findByText(/Page 2 could not be read/),
    ).toBeInTheDocument();

    let resolvePoll!: (value: PdfImportRead) => void;
    getJob.mockReset();
    getJob.mockImplementation(
      () =>
        new Promise<PdfImportRead>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    retryJob.mockResolvedValue(
      job({
        status: "analyzing",
        result: initial.result,
        chunks: initial.chunks,
      }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed pages" }),
    );

    expect(retryJob).toHaveBeenCalledTimes(1);
    expect(retryJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID);
    expect(
      await screen.findByRole("button", { name: "Retrying…" }),
    ).toBeDisabled();
    expect(
      screen.getByLabelText("Retrying the unread pages"),
    ).toBeInTheDocument();
    await waitFor(() => expect(resolvePoll).toBeTypeOf("function"));

    act(() => {
      resolvePoll(
        readyJob([
          validRow,
          reviewRow("row-2", { title: "Blue Nude", artistName: "Marta Cas" }),
        ]),
      );
    });

    expect(
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    ).toBeEnabled();
    expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument();
    expect(screen.getByText("Blue Nude")).toBeInTheDocument();
    // Existing rows keep their ids; the new work appends.
    expect(screen.getByTestId("photos-cell-row-0")).toBeInTheDocument();
    expect(screen.getByTestId("photos-cell-row-2")).toBeInTheDocument();
  });

  it("keeps the reviewed rows and the banner when the retry request fails", async () => {
    const initial = failedJob([validRow]);
    await renderJob(initial);
    await screen.findByText(/Page 2 could not be read/);

    retryJob.mockRejectedValue(new Error("conflict"));

    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed pages" }),
    );

    expect(
      await screen.findByText(/The pages could not be retried/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Page 2 could not be read/)).toBeInTheDocument();
    expect(screen.getByTestId("photos-cell-row-0")).toBeInTheDocument();
    expect(screen.queryByText(/quota/i)).not.toBeInTheDocument();
  });

  it("keeps the reviewed rows and the banner when the ranges fail again", async () => {
    const initial = failedJob([validRow]);
    await renderJob(initial);
    await screen.findByText(/Page 2 could not be read/);

    // The retry reaches `ready` with the same unread range: nothing was lost.
    getJob.mockResolvedValue(initial);
    retryJob.mockResolvedValue(
      job({
        status: "analyzing",
        result: initial.result,
        chunks: initial.chunks,
      }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed pages" }),
    );

    expect(
      await screen.findByRole("button", { name: "Retry failed pages" }),
    ).toBeEnabled();
    expect(screen.getByText(/Page 2 could not be read/)).toBeInTheDocument();
    expect(screen.getByTestId("photos-cell-row-0")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
    // A retry was already paid for; no quota message belongs here.
    expect(screen.queryByText(/quota/i)).not.toBeInTheDocument();
  });
});

describe("the review step", () => {
  it("unblocks Confirm when the missing cell is edited", async () => {
    await readToReview([brokenRow]);

    const blocked = await screen.findByRole("button", {
      name: /Fix 1 selected row to continue/,
    });
    expect(blocked).toBeDisabled();

    await editCell("row-1", "artistName", "Alfredo Ramos");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Confirm 1 artwork" }),
      ).toBeEnabled(),
    );
  });

  it("unblocks Confirm when the broken row is deselected", async () => {
    await readToReview([validRow, brokenRow]);

    expect(
      await screen.findByRole("button", {
        name: /Fix 1 selected row to continue/,
      }),
    ).toBeDisabled();

    // Header checkbox first, then one per rendered row.
    const checkboxes = screen.getAllByRole("checkbox");
    await userEvent.click(checkboxes[2]);

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Confirm 1 artwork" }),
      ).toBeEnabled(),
    );
  });

  it("adds a row that starts blocked and becomes importable when filled", async () => {
    await readToReview([validRow]);
    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    await userEvent.click(screen.getByRole("button", { name: "Add row" }));

    expect(
      await screen.findByRole("button", {
        name: /Fix 1 selected row to continue/,
      }),
    ).toBeDisabled();

    const titleCells = Array.from(
      document.querySelectorAll<HTMLElement>('[data-field="title"]'),
    );
    const added = titleCells[titleCells.length - 1];
    const addedId = added?.getAttribute("data-row-id");
    expect(addedId).toBeTruthy();
    expect(addedId).not.toBe("row-0");

    await editCell(addedId!, "title", "Blue Nude");
    await editCell(addedId!, "artistName", "Marta Cas");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Confirm 2 artworks" }),
      ).toBeEnabled(),
    );
  });

  it("warns when the 300-candidate cap left photos out", async () => {
    await readToReview(
      [validRow],
      undefined,
      extraction({ droppedCandidateCount: 5 }),
    );

    expect(
      await screen.findByText(/Some candidate photos were left out/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/5 candidate photos were left out/),
    ).toBeInTheDocument();
    // The warning never blocks the batch.
    expect(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
  });

  it("keeps a possible duplicate and a failed page range as warnings", async () => {
    const duplicate = { ...validRow, possibleDuplicate: true };
    getJob.mockResolvedValue(
      job({
        status: "ready",
        chunks: [],
        result: result([duplicate], {
          skippedFields: ["condition"],
          failedPageRanges: [{ fromPage: 2, toPage: 2 }],
        }),
      }),
    );
    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    // The gate still says ready: a boundary twin and an unread page are facts
    // the member weighs, not reasons to block the batch.
    expect(
      await screen.findByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
    expect(screen.getByText(/1 row may repeat a work/)).toBeInTheDocument();
    expect(screen.getAllByText("possible duplicate").length).toBeGreaterThan(0);
    expect(screen.getByText(/Page 2 could not be read/)).toBeInTheDocument();
    expect(
      screen.getByText(/Skipped fields|Condition — not recorded/),
    ).toBeInTheDocument();
  });

  it("opens the local source PDF while this session still holds it", async () => {
    await readToReview();
    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await userEvent.click(
      screen.getByRole("button", { name: "View source PDF" }),
    );

    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(URL.createObjectURL).toHaveBeenCalledWith(pdfFile);
    expect(open).toHaveBeenCalledWith(
      "blob:pdf-source",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("asks for the file again after a refresh dropped it", async () => {
    getJob.mockResolvedValue(readyJob());
    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await userEvent.click(
      screen.getByRole("button", { name: "View source PDF" }),
    );

    // No File is held: the button opens the picker's prompt instead of
    // pretending the tab still has the document.
    expect(open).not.toHaveBeenCalled();
    await userEvent.upload(screen.getByTestId("pdf-source-input"), pdfFile);

    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(URL.createObjectURL).toHaveBeenCalledWith(pdfFile);
    expect(open).toHaveBeenCalledWith(
      "blob:pdf-source",
      "_blank",
      "noopener,noreferrer",
    );
  });
});

describe("the review photos", () => {
  const c1 = candidate("c1");
  const c2 = candidate("c2");

  it("shows the primary photo from this session's staged preview", async () => {
    const rows = [photoRow("row-0", ["c1"])];

    await readToReview(
      rows,
      undefined,
      extraction({ candidates: [c1] }),
      readyPhotoJob(rows, [c1]),
      [preview("c1")],
    );

    const cell = await screen.findByTestId("photos-cell-row-0");
    const image = within(cell).getByRole("img", { name: "Photo c1" });
    expect(image).toHaveAttribute("src", "/api/v1/media?key=session-c1");
    expect(within(cell).getByTestId("photo-c1")).toHaveAttribute(
      "data-primary",
      "true",
    );
    expect(within(cell).getByTestId("photo-count-row-0")).toHaveTextContent(
      "1 of 10",
    );
  });

  it("rebuilds the staged review thumbnail's key after a reload", async () => {
    const rows = [photoRow("row-0", ["c1"])];
    await renderJob(readyPhotoJob(rows, [c1]));

    const cell = screen.getByTestId("photos-cell-row-0");
    // The session preview map is gone; the owner is the uploader, so the same
    // staged key the presign signed is addressable through the media proxy.
    expect(within(cell).getByRole("img", { name: "Photo c1" })).toHaveAttribute(
      "src",
      `/api/v1/media?key=${encodeURIComponent(
        `staging/u1/${CATALOGUE_ID}/${JOB_ID}/c1_square_sm.webp`,
      )}`,
    );
  });

  it("moves a tray photo onto an artwork", async () => {
    await renderJob(readyPhotoJob([photoRow("row-0", [])], [c1]));

    const tray = await openTray();
    await userEvent.click(
      within(tray).getByRole("button", {
        name: "Move Photo c1 to an artwork",
      }),
    );
    await chooseMenuItem("Move to Row 1: Study in Red");

    const cell = screen.getByTestId("photos-cell-row-0");
    expect(within(cell).getByTestId("photo-c1")).toBeInTheDocument();
    expect(screen.getByTestId("photo-count-row-0")).toHaveTextContent(
      "1 of 10",
    );
    // The tray is derived: the moved photo is no longer in it.
    expect(screen.queryByTestId("tray-photo-c1")).not.toBeInTheDocument();
  });

  it("moves a photo from one artwork to another, and the first loses it", async () => {
    await renderJob(
      readyPhotoJob(
        [
          photoRow("row-0", ["c1"], {
            title: "Study in Red",
            artistName: "Alfredo Ramos",
          }),
          photoRow("row-1", [], {
            title: "Blue Nude",
            artistName: "Marta Cas",
          }),
        ],
        [c1],
      ),
    );

    const manager = await openPhotoManager("row-0");
    await userEvent.click(
      within(manager).getByRole("button", {
        name: "Move Photo c1 to another artwork",
      }),
    );
    await chooseMenuItem("Move to Row 2: Blue Nude");

    expect(screen.getByTestId("photo-count-row-0")).toHaveTextContent(
      "0 of 10",
    );
    expect(screen.getByTestId("photo-count-row-1")).toHaveTextContent(
      "1 of 10",
    );
    // Move-only: one copy across the table, not one per row.
    expect(screen.getAllByTestId("photo-c1")).toHaveLength(1);
  });

  it("reorders a row so the moved photo becomes the primary", async () => {
    await renderJob(readyPhotoJob([photoRow("row-0", ["c1", "c2"])], [c1, c2]));

    const manager = await openPhotoManager("row-0");
    await userEvent.click(
      within(manager).getByRole("button", { name: "Move Photo c2 up" }),
    );

    const cell = screen.getByTestId("photos-cell-row-0");
    expect(within(cell).getByTestId("photo-c2")).toHaveAttribute(
      "data-primary",
      "true",
    );
    expect(within(cell).getByTestId("photo-c1")).not.toHaveAttribute(
      "data-primary",
    );
  });

  it("removes a photo back to the tray", async () => {
    await renderJob(readyPhotoJob([photoRow("row-0", ["c1"])], [c1]));

    const manager = await openPhotoManager("row-0");
    await userEvent.click(
      within(manager).getByRole("button", { name: "Remove Photo c1" }),
    );

    expect(screen.getByTestId("photo-count-row-0")).toHaveTextContent(
      "0 of 10",
    );
    const tray = await openTray();
    expect(within(tray).getByTestId("tray-photo-c1")).toBeInTheDocument();
  });

  it("refuses an eleventh photo with a notice and sends nothing", async () => {
    const ten = Array.from({ length: 10 }, (_, index) =>
      candidate(`p${index}`),
    );
    const extra = candidate("extra");

    await renderJob(
      readyPhotoJob(
        [
          photoRow(
            "row-0",
            ten.map((entry) => entry.entryId),
          ),
        ],
        [...ten, extra],
      ),
    );

    const tray = await openTray();
    await userEvent.click(
      within(tray).getByRole("button", {
        name: "Move Photo extra to an artwork",
      }),
    );
    await chooseMenuItem("Move to Row 1: Study in Red");

    expect(
      await screen.findByText(/already has 10 photos/),
    ).toBeInTheDocument();
    expect(screen.getByTestId("photo-count-row-0")).toHaveTextContent(
      "10 of 10",
    );
    // The refusal is an action's, not the batch's: Confirm still stands.
    expect(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
  });

  it("filters the tray by page", async () => {
    await renderJob(
      readyPhotoJob(
        [photoRow("row-0", [])],
        [candidate("c1", 1), candidate("c2", 2)],
      ),
    );

    const tray = await openTray();
    expect(within(tray).getByTestId("tray-photo-c1")).toBeInTheDocument();
    expect(within(tray).getByTestId("tray-photo-c2")).toBeInTheDocument();

    const select = within(tray).getByRole("combobox", { name: /Page/ });
    await userEvent.click(select);
    await waitFor(() =>
      expect(select).toHaveAttribute("aria-expanded", "true"),
    );
    const pageTwo = screen
      .queryAllByRole("option", { hidden: true })
      .find((option) => option.textContent === "Page 2");
    expect(pageTwo).toBeDefined();
    await userEvent.click(pageTwo!);

    expect(within(tray).queryByTestId("tray-photo-c1")).not.toBeInTheDocument();
    expect(within(tray).getByTestId("tray-photo-c2")).toBeInTheDocument();
  });

  it("blocks Confirm when one photo is on two selected artworks", async () => {
    await renderJob(
      readyPhotoJob(
        [
          photoRow("row-0", ["c1"]),
          photoRow("row-1", ["c1"], {
            title: "Blue Nude",
            artistName: "Marta Cas",
          }),
        ],
        [c1],
      ),
    );

    expect(
      await screen.findByRole("button", {
        name: "Fix the photo assignments to continue",
      }),
    ).toBeDisabled();
    expect(
      screen.getByText(/A photo is on more than one artwork/),
    ).toBeInTheDocument();
  });
});

describe("the import step", () => {
  it("posts the selection once and follows progress to the published summary", async () => {
    getJob.mockResolvedValue(
      readyJob([
        validRow,
        reviewRow("row-1", {
          title: "Blue Nude",
          artistName: "Marta Cas",
        }),
      ]),
    );
    // The review's own first read is the settled job; the step's polling is
    // what advances the progress after Confirm.
    let confirmed = false;
    let polls = 0;
    getJob.mockImplementation(() => {
      if (!confirmed)
        return Promise.resolve(
          readyJob([
            validRow,
            reviewRow("row-1", {
              title: "Blue Nude",
              artistName: "Marta Cas",
            }),
          ]),
        );
      polls += 1;
      return Promise.resolve(
        polls < 2
          ? confirmingJob({ completed: 1, total: 2, inserted: 1, rejected: 0 })
          : importedJob({ completed: 2, total: 2, inserted: 2, rejected: 0 }),
      );
    });
    confirmJob.mockImplementation(() => {
      confirmed = true;
      return Promise.resolve(
        confirmingJob({
          completed: 0,
          total: 2,
          inserted: 0,
          rejected: 0,
        }),
      );
    });

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`, {
      strict: true,
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    );

    expect(
      await screen.findByText(/Importing 1 of 2 artworks…/),
    ).toBeInTheDocument();
    expect(await screen.findByText("2 artworks imported")).toBeInTheDocument();
    expect(
      screen.getByText(/2 artworks are published in this catalogue/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "View catalogue" }),
    ).toHaveAttribute("href", `/manage/catalogue/casa-${CATALOGUE_ID}`);

    // StrictMode runs the effect twice in development; a confirm is a write of
    // real documents, so the ref must make the second setup a no-op.
    expect(confirmJob).toHaveBeenCalledTimes(1);
    expect(confirmJob).toHaveBeenCalledWith(
      CATALOGUE_ID,
      JOB_ID,
      expect.arrayContaining([
        expect.objectContaining({ rowId: "row-0", photos: [] }),
        expect.objectContaining({ rowId: "row-1", photos: [] }),
      ]),
    );
  });

  it("sends each row's photos in display order", async () => {
    const rows = [photoRow("row-0", ["c2", "c1"])];
    getJob.mockResolvedValue(
      readyPhotoJob(rows, [candidate("c1"), candidate("c2")]),
    );
    confirmJob.mockResolvedValue(
      importedJob({ completed: 1, total: 1, inserted: 1, rejected: 0 }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await userEvent.click(
      await screen.findByRole("button", { name: "Confirm 1 artwork" }),
    );

    await screen.findByText("1 artwork imported");
    expect(confirmJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID, [
      expect.objectContaining({
        rowId: "row-0",
        photos: [{ entryId: "c2" }, { entryId: "c1" }],
      }),
    ]);
  });

  it("names the skipped fields in the final summary", async () => {
    getJob.mockResolvedValue(
      job({
        status: "ready",
        chunks: [],
        result: result([validRow], { skippedFields: ["condition"] }),
      }),
    );
    confirmJob.mockResolvedValue(
      importedJob({ completed: 1, total: 1, inserted: 1, rejected: 0 }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await userEvent.click(
      await screen.findByRole("button", { name: "Confirm 1 artwork" }),
    );

    expect(await screen.findByText("1 artwork imported")).toBeInTheDocument();
    expect(screen.getByText(/Skipped fields: Condition/)).toBeInTheDocument();
  });
});
