import { afterEach, describe, expect, it, vi } from "vitest";
import { pdfImportService } from "@/services/pdfImportService";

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

  it("sends the transcript, never the PDF's bytes", async () => {
    const calls = stubFetch(ok({ ...wireJob, status: "analyzing" }, 202));

    await pdfImportService.analyze("c1", "job0000001", {
      transcript: "--- page 1 ---\nStudy in Red",
    });

    expect(calls[0]?.url).toBe(
      "/api/v1/catalogues/c1/import/pdf/job0000001/analyze",
    );
    expect(bodyOf(calls[0])).toEqual({
      transcript: "--- page 1 ---\nStudy in Red",
      candidates: [],
    });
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
