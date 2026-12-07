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
import { PdfImportRoute } from "@/routePages";
import { PdfExtractError } from "@/components/manage/import/pdf/pdfProtocol";
import {
  extractPdf as extractPdfModule,
  type PdfExtraction,
} from "@/components/manage/import/pdf/pdfExtractClient";
import type { PdfScanUpload } from "@/components/manage/import/pdf/scanRender";
import { catalogueService } from "@/services/catalogueService";
import { ApiRequestError } from "@/services/api";
import { pdfImportService } from "@/services/pdfImportService";
import {
  readReviewState,
  reviewStateKey,
  writeReviewState,
} from "@/components/manage/import/pdf/pdfReviewState";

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
    active: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    presignCandidates: vi.fn(),
    stageCandidates: vi.fn(),
    stageScans: vi.fn(),
    analyze: vi.fn(),
    retry: vi.fn(),
    confirm: vi.fn(),
    discard: vi.fn(),
  },
}));

vi.mock("@/components/manage/import/pdf/pdfExtractClient", () => ({
  extractPdf: vi.fn(),
}));

// The route test renders the manage shell; its account control reads auth,
// which is not this suite's subject.
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    currentUser: null,
    me: null,
    login: vi.fn(),
    logout: vi.fn(),
  }),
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
const activeJob = vi.mocked(pdfImportService.active);
const createJob = vi.mocked(pdfImportService.create);
const getJob = vi.mocked(pdfImportService.get);
const stageCandidates = vi.mocked(pdfImportService.stageCandidates);
const stageScans = vi.mocked(pdfImportService.stageScans);
const analyzeJob = vi.mocked(pdfImportService.analyze);
const retryJob = vi.mocked(pdfImportService.retry);
const confirmJob = vi.mocked(pdfImportService.confirm);
const discardJob = vi.mocked(pdfImportService.discard);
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
  fileSize: 1024,
  pageCount: 4,
  status: "analyzing",
  chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
  candidates: [],
  scans: [],
  droppedCandidateCount: 0,
  createdAt: stamp,
  updatedAt: stamp,
  expiresAt: { seconds: 4_000_000_000, nanoseconds: 0 },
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
  const input = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  );
  if (input === null) throw new Error(`No editable input in ${field}`);
  await userEvent.click(input);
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
    name: /Photos on/,
  });
};

/**
 * The move target is a searchable Select. Its dropdown renders in a portal and
 * the modal's focus trap marks it hidden, so the option is searched including
 * hidden nodes and matched by its visible title.
 */
const chooseMoveTarget = async (
  scope: HTMLElement,
  photoName: string,
  title: string,
): Promise<void> => {
  const select = within(scope).getByRole("combobox", {
    name: `Move ${photoName} to an artwork`,
  });
  await userEvent.click(select);
  await userEvent.type(select, title);
  const option = await screen.findByRole("option", {
    name: title,
    hidden: true,
  });
  await userEvent.click(option);
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  getCatalogue.mockResolvedValue(CATALOGUE);
  activeJob.mockResolvedValue(null);
  getJob.mockResolvedValue(readyJob());
  stageCandidates.mockResolvedValue([]);
  stageScans.mockResolvedValue([]);
  discardJob.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("the import route", () => {
  it("mounts inside the manage shell", async () => {
    render(
      <MantineProvider>
        <ModalsProvider>
          <Notifications />
          <MemoryRouter
            initialEntries={[`/manage/catalogue/${CATALOGUE_ID}/import/pdf`]}
          >
            <Routes>
              <Route
                path="/manage/catalogue/:catalogueId/import/pdf"
                element={<PdfImportRoute />}
              />
            </Routes>
          </MemoryRouter>
        </ModalsProvider>
      </MantineProvider>,
    );

    // The page is client-only and lazy: wait for its file step, then prove the
    // authenticated frame is still around it. Without the route's ManageLayout
    // the mounted page replaced the fallback's frame with bare content.
    await waitFor(
      () => expect(document.querySelector('input[type="file"]')).not.toBeNull(),
      { timeout: 5000 },
    );
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });
});

describe("a job the address names", () => {
  it("explains a missing import, what survived, and the way back", async () => {
    getJob.mockResolvedValue(null);
    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByText("Could not open this import"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing was imported — return to the catalogue/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to catalogue" }),
    ).toHaveAttribute("href", `/manage/catalogue/casa-${CATALOGUE_ID}`);
  });
});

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

  it("starts reading as soon as a PDF is chosen", async () => {
    renderPage();
    await screen.findByText(/Being imported into/i);
    createJob.mockResolvedValue(job({ status: "uploading", chunks: [] }));
    analyzeJob.mockResolvedValue(
      job({
        status: "analyzing",
        chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
      }),
    );
    extractPdf.mockResolvedValue(extraction());

    await chooseFile(pdfFile);

    await waitFor(() => expect(extractPdf).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();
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
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();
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

  it("names the next pending range while earlier chunks finish", async () => {
    getJob.mockResolvedValue(
      job({
        status: "analyzing",
        pageCount: 41,
        chunks: [
          { index: 0, fromPage: 1, toPage: 20, status: "succeeded" },
          { index: 1, fromPage: 20, toPage: 39, status: "pending" },
          { index: 2, fromPage: 39, toPage: 41, status: "pending" },
        ],
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByText(/Reading details: pages 20–39 of 41…/),
    ).toBeInTheDocument();
  });

  it("sends the transcript, candidate metadata and page text, never the source PDF", async () => {
    await readToReview();
    await screen.findByRole("button", { name: /Confirm 1 artwork/ });

    expect(createJob).toHaveBeenCalledTimes(1);
    expect(createJob).toHaveBeenCalledWith(CATALOGUE_ID, {
      fileName: "archive.pdf",
      fileSize: pdfFile.size,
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
      droppedCandidateCount: 0,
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
      droppedCandidateCount: 0,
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

    await chooseMoveTarget(tray, "Page 4 scan", "Study in Red");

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
      screen.getByRole("button", { name: "Try failed pages again" }),
    );

    expect(retryJob).toHaveBeenCalledTimes(1);
    expect(retryJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID);
    expect(
      await screen.findByRole("button", { name: "Trying again…" }),
    ).toBeDisabled();
    expect(
      screen.getByLabelText("Trying the unread pages again"),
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
    expect(
      within(cell("row-2", "title")).getByDisplayValue("Blue Nude"),
    ).toBeInTheDocument();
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
      screen.getByRole("button", { name: "Try failed pages again" }),
    );

    expect(
      await screen.findByText(/Could not read the failed pages again/),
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
      screen.getByRole("button", { name: "Try failed pages again" }),
    );

    expect(
      await screen.findByRole("button", { name: "Try failed pages again" }),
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

    const confirm = await screen.findByRole("button", {
      name: "Confirm 1 artwork",
    });
    expect(confirm).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Fix 1 row to continue/ }),
    ).toBeInTheDocument();

    await editCell("row-1", "artistName", "Alfredo Ramos");

    await waitFor(() => expect(confirm).toBeEnabled());
    expect(
      screen.queryByRole("button", { name: /Fix 1 row/ }),
    ).not.toBeInTheDocument();
  });

  it("unblocks Confirm when the broken row is deselected", async () => {
    await readToReview([validRow, brokenRow]);

    expect(
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Fix 1 row to continue/ }),
    ).toBeInTheDocument();

    // Header checkbox first, then one per rendered row.
    const checkboxes = screen.getAllByRole("checkbox");
    await userEvent.click(checkboxes[2]);

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Confirm 1 artwork" }),
      ).toBeEnabled(),
    );
    expect(
      screen.queryByRole("button", { name: /Fix 1 row/ }),
    ).not.toBeInTheDocument();
  });

  it("adds a row that starts blocked and becomes importable when filled", async () => {
    await readToReview([validRow]);
    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    await userEvent.click(screen.getByRole("button", { name: "Add row" }));

    expect(
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Fix 1 row to continue/ }),
    ).toBeInTheDocument();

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
    expect(
      screen.queryByRole("button", { name: /Fix 1 row/ }),
    ).not.toBeInTheDocument();
  });

  it("walks to the next invalid cell across pages", async () => {
    const many = Array.from({ length: 26 }, (_, index) =>
      reviewRow(`row-${index}`, {
        title: `Work ${index + 1}`,
        artistName: index === 25 ? "" : "Alfredo Ramos",
      }),
    );

    await readToReview(many);

    expect(
      await screen.findByRole("button", { name: "Confirm 26 artworks" }),
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: /Fix 1 row to continue/ }),
    );

    await waitFor(() => {
      const input = document.querySelector<HTMLElement>(
        '[data-row-id="row-25"][data-field="artistName"] input',
      );
      expect(input).toHaveFocus();
    });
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

  it("restores the dropped-candidate notice from the job after a reload", async () => {
    getJob.mockResolvedValue(
      job({
        status: "ready",
        chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "succeeded" }],
        result: result([validRow]),
        droppedCandidateCount: 7,
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByText(/Some candidate photos were left out/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/7 candidate photos were left out/),
    ).toBeInTheDocument();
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

  it("names the photo manager by the work, not the row", async () => {
    const rows = [photoRow("row-0", ["c1"])];

    await renderJob(readyPhotoJob(rows, [c1]));
    const manager = await openPhotoManager("row-0");

    expect(manager).toHaveAccessibleName("Photos on Study in Red");
    expect(within(manager).queryByText(/Row \d/)).not.toBeInTheDocument();
  });

  it("falls back to the row number when the work has no title", async () => {
    const rows = [
      photoRow("row-0", ["c1"], { title: "", artistName: "Alfredo Ramos" }),
    ];

    await renderJob(readyPhotoJob(rows, [c1]));
    const manager = await openPhotoManager("row-0");

    expect(manager).toHaveAccessibleName("Photos on Row 1");
  });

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
    await chooseMoveTarget(tray, "Photo c1", "Study in Red");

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
    await chooseMoveTarget(manager, "Photo c1", "Blue Nude");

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
    await chooseMoveTarget(tray, "Photo extra", "Study in Red");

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
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /Fix \d+ row/ }),
    ).not.toBeInTheDocument();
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

describe("resuming an unfinished import", () => {
  it("names the active file and status, and Resume opens its job", async () => {
    const unfinished = readyJob();
    activeJob.mockResolvedValue(unfinished);
    getJob.mockResolvedValue(unfinished);

    renderPage();

    expect(
      await screen.findByText(/You have an unfinished import/),
    ).toBeInTheDocument();
    expect(screen.getByText("archive.pdf")).toBeInTheDocument();
    expect(screen.getByText(/ready to review/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Resume" }));

    // The canonical address is slug-and-id, and the normal job load takes over.
    expect(await screen.findByTestId("photos-cell-row-0")).toBeInTheDocument();
    expect(screen.getByTestId("location").textContent).toBe(
      `/manage/catalogue/casa-${CATALOGUE_ID}/import/pdf/${JOB_ID}`,
    );
    expect(getJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID);
  });

  it("discards after confirmation, deletes the job and clears the draft", async () => {
    const unfinished = readyJob();
    activeJob.mockResolvedValue(unfinished);
    writeReviewState(CATALOGUE_ID, JOB_ID, {
      rows: [validRow],
      selectedRowIds: ["row-0"],
    });

    renderPage();
    await screen.findByText(/You have an unfinished import/);

    await userEvent.click(
      screen.getByRole("button", { name: /Discard & start over/ }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Discard this import/,
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Discard import" }),
    );

    await waitFor(() =>
      expect(discardJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID),
    );
    expect(
      screen.queryByText(/You have an unfinished import/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Drag a PDF here or click to select/),
    ).toBeInTheDocument();
    expect(
      localStorage.getItem(reviewStateKey(CATALOGUE_ID, JOB_ID)),
    ).toBeNull();
  });

  it("turns a create conflict into the active banner instead of an error", async () => {
    const unfinished = readyJob();
    // The first load sees nothing; the create's 409 then finds the job.
    activeJob.mockResolvedValueOnce(null).mockResolvedValue(unfinished);
    createJob.mockRejectedValue(
      new ApiRequestError(
        409,
        "conflict",
        "An import is already in progress for this catalogue.",
      ),
    );
    extractPdf.mockResolvedValue(extraction());

    renderPage();
    await screen.findByText(/Being imported into/i);
    await chooseFile(pdfFile);

    expect(
      await screen.findByText(/You have an unfinished import/),
    ).toBeInTheDocument();
    expect(screen.getByText("archive.pdf")).toBeInTheDocument();
    expect(
      screen.queryByText(/The import could not be started/i),
    ).not.toBeInTheDocument();
    // Nothing was created, staged or analysed.
    expect(createJob).toHaveBeenCalledTimes(1);
    expect(stageCandidates).not.toHaveBeenCalled();
    expect(analyzeJob).not.toHaveBeenCalled();
    // The unfinished job owns the step: another PDF is not on offer.
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it("blocks another PDF after Back and resumes the reviewed job", async () => {
    getJob.mockResolvedValue(readyJob());

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByRole("button", { name: "Confirm 1 artwork" });

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(
      await screen.findByText(/You have an unfinished import/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Choose another PDF/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Drag a PDF here or click to select/),
    ).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Resume" }));

    expect(
      await screen.findByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeInTheDocument();
  });

  it("blocks another PDF after Back from a read in progress", async () => {
    getJob.mockResolvedValue(
      job({
        status: "analyzing",
        chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByText(/Reading details/);

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(
      await screen.findByText(/You have an unfinished import/),
    ).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe("reloading a review", () => {
  const c1 = candidate("c1");
  const c2 = candidate("c2");

  it("selects every row on a first visit with no saved draft", async () => {
    getJob.mockResolvedValue(
      readyPhotoJob([
        photoRow("row-0", []),
        photoRow("row-1", [], {
          title: "Blue Nude",
          artistName: "Marta Cas",
        }),
      ]),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByRole("button", { name: "Confirm 2 artworks" }),
    ).toBeEnabled();
  });

  it("restores edited values, a reordered assignment and an added row", async () => {
    const savedAdded = {
      rowId: "added-row",
      values: pdfArtworkReviewValuesSchema.parse({
        title: "Added by hand",
        artistName: "Marta Cas",
      }),
      photos: [],
    };
    writeReviewState(CATALOGUE_ID, JOB_ID, {
      rows: [
        photoRow("row-0", ["c2", "c1"], {
          title: "Study in Red (1985)",
          artistName: "Alfredo Ramos",
        }),
        savedAdded,
      ],
      // Only one row was ticked when the draft was written; the restored
      // table must not default-select the added row as well.
      selectedRowIds: ["row-0"],
    });
    getJob.mockResolvedValue(
      readyPhotoJob([photoRow("row-0", ["c1"])], [c1, c2]),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByTestId("photos-cell-row-0");

    // The saved row's edited value wins over the server's.
    expect(
      within(cell("row-0", "title")).getByDisplayValue("Study in Red (1985)"),
    ).toBeInTheDocument();
    // Its move and reorder survive, with c2 now primary.
    const rowCell = screen.getByTestId("photos-cell-row-0");
    expect(within(rowCell).getByTestId("photo-c2")).toHaveAttribute(
      "data-primary",
      "true",
    );
    expect(within(rowCell).getByTestId("photo-count-row-0")).toHaveTextContent(
      "2 of 10",
    );
    // The member's added row is not in the server's result but is restored.
    expect(screen.getByTestId("photos-cell-added-row")).toBeInTheDocument();
    expect(
      within(cell("added-row", "title")).getByDisplayValue("Added by hand"),
    ).toBeInTheDocument();
    // The draft's selection is restored exactly: the added row exists but is
    // not ticked, so Confirm counts one artwork rather than two.
    expect(
      await screen.findByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeEnabled();
  });

  it("appends a row the retry added after the saved set was written", async () => {
    writeReviewState(CATALOGUE_ID, JOB_ID, {
      rows: [
        photoRow("row-0", ["c1"], {
          title: "Study in Red",
          artistName: "Alfredo Ramos",
        }),
      ],
      selectedRowIds: ["row-0"],
    });
    const retried = reviewRow("row-retry", {
      title: "Blue Nude",
      artistName: "Marta Cas",
    });
    getJob.mockResolvedValue(
      readyPhotoJob(
        [
          photoRow("row-0", ["c1"], {
            title: "Study in Red",
            artistName: "Alfredo Ramos",
          }),
          retried,
        ],
        [c1],
      ),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByTestId("photos-cell-row-0");

    expect(screen.getByTestId("photos-cell-row-retry")).toBeInTheDocument();
    expect(
      within(cell("row-retry", "title")).getByDisplayValue("Blue Nude"),
    ).toBeInTheDocument();
  });

  it("drops a saved photo id the job's catalog no longer has", async () => {
    writeReviewState(CATALOGUE_ID, JOB_ID, {
      rows: [
        photoRow("row-0", ["stale", "c1"], {
          title: "Study in Red",
          artistName: "Alfredo Ramos",
        }),
      ],
      selectedRowIds: ["row-0"],
    });
    getJob.mockResolvedValue(readyPhotoJob([photoRow("row-0", [])], [c1]));

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByTestId("photos-cell-row-0");

    const rowCell = screen.getByTestId("photos-cell-row-0");
    expect(
      within(rowCell).queryByTestId("photo-stale"),
    ).not.toBeInTheDocument();
    expect(within(rowCell).getByTestId("photo-c1")).toBeInTheDocument();
    expect(within(rowCell).getByTestId("photo-count-row-0")).toHaveTextContent(
      "1 of 10",
    );
    await waitFor(() =>
      expect(readReviewState(CATALOGUE_ID, JOB_ID)?.rows[0]?.photos).toEqual([
        "c1",
      ]),
    );
  });

  it("saves an edit and a photo move back into the job's draft", async () => {
    getJob.mockResolvedValue(readyPhotoJob([photoRow("row-0", [])], [c1]));

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByTestId("photos-cell-row-0");

    await editCell("row-0", "title", "Study in Blue");

    await waitFor(() =>
      expect(readReviewState(CATALOGUE_ID, JOB_ID)?.rows[0]?.values.title).toBe(
        "Study in Blue",
      ),
    );

    const tray = await openTray();
    await chooseMoveTarget(tray, "Photo c1", "Study in Blue");

    await waitFor(() =>
      expect(readReviewState(CATALOGUE_ID, JOB_ID)?.rows[0]?.photos).toEqual([
        "c1",
      ]),
    );
  });
});

describe("expiry and terminal phases", () => {
  it("disables Confirm and Retry, explains the expiry and still offers Discard", async () => {
    const expiredAt = { seconds: 1, nanoseconds: 0 };
    getJob.mockResolvedValue(
      job({
        status: "ready",
        expiresAt: expiredAt,
        chunks: [
          { index: 0, fromPage: 1, toPage: 4, status: "succeeded" },
          { index: 1, fromPage: 5, toPage: 5, status: "failed" },
        ],
        result: result([validRow], {
          failedPageRanges: [{ fromPage: 5, toPage: 5 }],
        }),
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByText("This import has expired"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm 1 artwork" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Try failed pages again" }),
    ).toBeDisabled();

    // The way out is still available, and it is the same confirmed discard.
    await userEvent.click(
      screen.getByRole("button", { name: /Discard & start over/ }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Discard this import/,
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Discard import" }),
    );
    await waitFor(() =>
      expect(discardJob).toHaveBeenCalledWith(CATALOGUE_ID, JOB_ID),
    );
    expect(
      await screen.findByText(/Drag a PDF here or click to select/),
    ).toBeInTheDocument();
    expect(screen.getByTestId("location").textContent).toBe(
      `/manage/catalogue/casa-${CATALOGUE_ID}/import/pdf`,
    );
  });

  it("clears the saved draft once the job is imported", async () => {
    writeReviewState(CATALOGUE_ID, JOB_ID, {
      rows: [validRow],
      selectedRowIds: ["row-0"],
    });
    getJob.mockResolvedValue(
      importedJob({ completed: 1, total: 1, inserted: 1, rejected: 0 }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(await screen.findByText("1 artwork imported")).toBeInTheDocument();
    expect(
      localStorage.getItem(reviewStateKey(CATALOGUE_ID, JOB_ID)),
    ).toBeNull();
  });

  it("shows a human read error for a failed analysis, not the raw complaint", async () => {
    getJob.mockResolvedValue(
      job({
        status: "failed",
        error:
          '[{"path":["artworks",0,"title"],"message":"Too small: expected string to have >=1 characters"}]',
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(
      await screen.findByText(
        "The document could not be read. Nothing was imported — try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Too small/)).not.toBeInTheDocument();
  });

  it("renders a failed confirm in the import step, not the read step", async () => {
    getJob.mockResolvedValue(
      job({
        status: "failed",
        error: "The works could not be written.",
        result: result([validRow]),
        confirmProgress: {
          completed: 1,
          total: 1,
          inserted: 0,
          rejected: 1,
        },
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);

    expect(await screen.findByText("Could not import")).toBeInTheDocument();
    expect(
      screen.getByText("The works could not be written."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/This PDF could not be read/),
    ).not.toBeInTheDocument();
  });
});

describe("resuming an uploading job", () => {
  it("continues the existing job when the re-picked PDF has the same name, size and page count", async () => {
    const uploading = job({
      status: "uploading",
      chunks: [],
      fileSize: pdfFile.size,
    });
    getJob.mockReset();
    getJob.mockResolvedValueOnce(uploading).mockResolvedValue(readyJob());
    extractPdf.mockResolvedValue(extraction({ pageCount: 4 }));
    analyzeJob.mockResolvedValue(
      job({
        status: "analyzing",
        chunks: [{ index: 0, fromPage: 1, toPage: 4, status: "pending" }],
      }),
    );

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    expect(await screen.findByText(/Continue this import/)).toBeInTheDocument();
    // The only file that can continue this job is the same one.
    expect(
      screen.getByText(/^Choose the same PDF to continue$/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Choose another PDF/)).not.toBeInTheDocument();

    await chooseFile(pdfFile);

    expect(await screen.findByTestId("photos-cell-row-0")).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
    expect(stageCandidates).toHaveBeenCalledWith(
      CATALOGUE_ID,
      JOB_ID,
      expect.any(Array),
    );
    expect(analyzeJob).toHaveBeenCalledWith(
      CATALOGUE_ID,
      JOB_ID,
      expect.objectContaining({ transcript: EXTRACTED_TRANSCRIPT }),
    );
  });

  it("refuses a PDF with a different page count and starts no second job", async () => {
    getJob.mockReset();
    getJob.mockResolvedValue(
      job({ status: "uploading", chunks: [], fileSize: pdfFile.size }),
    );
    extractPdf.mockResolvedValue(extraction({ pageCount: 3 }));

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByText(/Continue this import/);

    await chooseFile(pdfFile);

    expect(
      await screen.findByText(/but the import was started with 4/),
    ).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
    expect(stageCandidates).not.toHaveBeenCalled();
    expect(analyzeJob).not.toHaveBeenCalled();
    // The job is still there to discard or re-pick the same file.
    expect(
      screen.getByRole("button", { name: /Discard & start over/ }),
    ).toBeInTheDocument();
  });

  it("refuses a different file name for the same page count", async () => {
    getJob.mockReset();
    getJob.mockResolvedValue(
      job({ status: "uploading", chunks: [], fileSize: pdfFile.size }),
    );
    extractPdf.mockResolvedValue(extraction());
    const other = new File(["%PDF-1.4\n"], "other.pdf", {
      type: "application/pdf",
    });

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByText(/Continue this import/);

    await chooseFile(other);

    expect(
      await screen.findByText(
        /This file is “other.pdf”, but the import was started with “archive.pdf”/,
      ),
    ).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
    expect(analyzeJob).not.toHaveBeenCalled();
  });

  it("refuses a different byte size for the same name and page count", async () => {
    getJob.mockReset();
    getJob.mockResolvedValue(
      job({ status: "uploading", chunks: [], fileSize: pdfFile.size }),
    );
    extractPdf.mockResolvedValue(extraction());
    const other = new File(["%PDF-1.4\nextra\n"], "archive.pdf", {
      type: "application/pdf",
    });

    renderPage(`/manage/catalogue/${CATALOGUE_ID}/import/pdf/${JOB_ID}`);
    await screen.findByText(/Continue this import/);

    await chooseFile(other);

    expect(
      await screen.findByText(
        new RegExp(
          `This file is ${other.size} bytes, but the import was started with ${pdfFile.size} bytes`,
        ),
      ),
    ).toBeInTheDocument();
    expect(createJob).not.toHaveBeenCalled();
    expect(analyzeJob).not.toHaveBeenCalled();
  });
});
