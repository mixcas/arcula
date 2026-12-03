import { afterEach, describe, expect, it, vi } from "vitest";
import type { PdfCandidate, PdfImportPresignEntry } from "@arcula/shared";
import { pdfImportService } from "@/services/pdfImportService";
import type { PdfCandidateUpload } from "@/components/manage/import/pdf/pdfPages";

/**
 * The four PDF import URLs and the shape of each body.
 *
 * Component suites stub the service and the API suite pins its routes, so the
 * seam between them is the one place a wrong URL or an accidentally attached
 * File would otherwise go unseen. The source PDF must never appear in a body:
 * the create request names the file, and the analyze request carries only the
 * transcript.
 */

interface Call {
  url: string;
  init: RequestInit;
}

const stubFetch = (answer: Response): Call[] => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Promise.resolve(answer.clone());
    }),
  );
  return calls;
};

const ok = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const wireJob = {
  id: "job0000001",
  catalogueId: "c1",
  uploaderId: "u1",
  fileName: "catalogue.pdf",
  pageCount: 3,
  status: "uploading",
  chunks: [],
  candidates: [],
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 1, nanoseconds: 0 },
  expiresAt: { seconds: 2, nanoseconds: 0 },
};

const bodyOf = (call: Call | undefined): unknown =>
  JSON.parse(call?.init.body as string);

const candidate = (
  entryId: string,
  overrides: Partial<PdfCandidate> = {},
): PdfCandidate => ({
  entryId,
  name: "Photo 1",
  page: 1,
  pages: [1],
  bounds: { x: 72, y: 162, width: 200, height: 150 },
  width: 400,
  height: 300,
  fullPage: false,
  ...overrides,
});

const upload = (index: number): PdfCandidateUpload => ({
  candidate: candidate(`candidate${index}`, { name: `Photo ${index + 1}` }),
  original: new Blob([new Uint8Array(8)], { type: "image/jpeg" }),
  thumbnail: new Blob([new Uint8Array(4)], { type: "image/webp" }),
});

const pageText = [
  {
    page: 1,
    width: 612,
    height: 792,
    lines: [{ text: "Study in Red", x: 72, y: 74, width: 103, height: 18 }],
  },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the PDF import service", () => {
  it("creates at the collection route with the measured page count and no file", async () => {
    const calls = stubFetch(ok(wireJob, 201));

    const job = await pdfImportService.create("c1", {
      fileName: "catalogue.pdf",
      pageCount: 3,
    });

    expect(job.id).toBe("job0000001");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/v1/catalogues/c1/import/pdf");
    expect(calls[0]?.init.method).toBe("POST");
    expect(bodyOf(calls[0])).toEqual({
      fileName: "catalogue.pdf",
      pageCount: 3,
      candidates: [],
    });
  });

  it("polls a single job and folds a missing one to null", async () => {
    const calls = stubFetch(ok(wireJob));

    await pdfImportService.get("c1", "job0000001");
    expect(calls[0]?.url).toBe("/api/v1/catalogues/c1/import/pdf/job0000001");

    stubFetch(
      ok(
        { error: { code: "not-found", message: "The import does not exist" } },
        404,
      ),
    );
    await expect(pdfImportService.get("c1", "gone000001")).resolves.toBeNull();
  });

  it("sends the transcript, candidates and positioned pages, never the PDF's bytes", async () => {
    const calls = stubFetch(ok({ ...wireJob, status: "analyzing" }, 202));
    const candidates = [candidate("candidate1")];

    await pdfImportService.analyze("c1", "job0000001", {
      transcript: "--- page 1 ---\nStudy in Red",
      candidates,
      pageText,
    });

    expect(calls[0]?.url).toBe(
      "/api/v1/catalogues/c1/import/pdf/job0000001/analyze",
    );
    expect(bodyOf(calls[0])).toEqual({
      transcript: "--- page 1 ---\nStudy in Red",
      candidates,
      pageText,
    });
  });

  it("presigns an original and a square_sm thumbnail per candidate in one batch", async () => {
    const entries: PdfImportPresignEntry[] = [
      {
        entryId: "candidate1",
        contentType: "image/jpeg",
        size: 32,
        name: "Photo 1",
      },
      {
        entryId: "candidate1",
        contentType: "image/webp",
        size: 16,
        name: "Photo 1",
        variant: "square_sm",
      },
    ];
    const targets = entries.map((entry, index) => ({
      entryId: entry.entryId,
      ...(entry.variant === undefined ? {} : { variant: entry.variant }),
      key: `staging/u1/c1/job0000001/${entry.entryId}.jpg`,
      uploadUrl: `https://storage.test/${index}`,
      method: "PUT" as const,
      headers: { "content-type": entry.contentType },
      url: `/api/v1/media?key=${entry.entryId}`,
      expiresAt: "2026-12-02T23:00:00.000Z",
    }));
    const calls = stubFetch(ok(targets));

    const answer = await pdfImportService.presignCandidates(
      "c1",
      "job0000001",
      entries,
    );

    expect(calls[0]?.url).toBe(
      "/api/v1/catalogues/c1/import/pdf/job0000001/presign",
    );
    expect(bodyOf(calls[0])).toEqual({ entries });
    expect(answer).toEqual(targets);
  });

  it("uploads originals and thumbnails six at a time with the signed headers", async () => {
    const uploads = Array.from({ length: 8 }, (_, index) => upload(index));
    const calls: Call[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL, init?: RequestInit) => {
        const call = { url: String(url), init: init ?? {} };
        calls.push(call);
        if (call.url.endsWith("/presign")) {
          const body = JSON.parse(call.init.body as string) as {
            entries: PdfImportPresignEntry[];
          };
          const targets = body.entries.map((entry, index) => ({
            entryId: entry.entryId,
            ...(entry.variant === undefined ? {} : { variant: entry.variant }),
            key: `staging/u1/c1/job0000001/${entry.entryId}-${index}.${entry.contentType.split("/")[1]}`,
            uploadUrl: `https://storage.test/${index}`,
            method: "PUT" as const,
            headers: {
              "content-type": entry.contentType,
              "x-amz-meta-name": entry.name,
            },
            url: `/api/v1/media?key=${entry.entryId}-${index}`,
            expiresAt: "2026-12-02T23:00:00.000Z",
          }));
          return Promise.resolve(ok(targets));
        }

        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return gate.then(() => {
          inFlight -= 1;
          return new Response(null, { status: 200 });
        });
      }),
    );

    const staging = pdfImportService.stageCandidates(
      "c1",
      "job0000001",
      uploads,
    );

    await vi.waitFor(() => expect(inFlight).toBe(6));
    release();
    const targets = await staging;

    expect(maxInFlight).toBe(6);
    expect(targets).toHaveLength(uploads.length * 2);
    const puts = calls.filter((call) => call.url.startsWith("https://"));
    expect(puts).toHaveLength(uploads.length * 2);
    for (const put of puts) {
      expect(put.init.method).toBe("PUT");
      expect(put.init.credentials).toBe("omit");
      expect(put.init.body).toBeInstanceOf(Blob);
      expect((put.init.body as Blob).type).not.toBe("application/pdf");
    }
  });

  it("posts the reviewed rows once to confirm", async () => {
    const rows = [
      {
        rowId: "row-0",
        title: "Study in Red",
        artistName: "Alfredo Ramos",
        status: "published" as const,
        photos: [],
      },
    ];
    const calls = stubFetch(
      ok(
        {
          ...wireJob,
          status: "confirming",
          confirmProgress: {
            completed: 0,
            total: 1,
            inserted: 0,
            rejected: 0,
          },
        },
        202,
      ),
    );

    const job = await pdfImportService.confirm("c1", "job0000001", rows);

    expect(job.confirmProgress?.total).toBe(1);
    expect(calls[0]?.url).toBe(
      "/api/v1/catalogues/c1/import/pdf/job0000001/confirm",
    );
    expect(bodyOf(calls[0])).toEqual({ rows });
  });
});
