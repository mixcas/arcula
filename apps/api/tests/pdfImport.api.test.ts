// API integration: PDF import against the real database.
//
// Only the outbound OpenRouter transport is faked — the injected `Complete`
// seam — so every other fact is real: the job row, the quota count, the
// merge, the catalogue adaptation and the confirmed artworks in Postgres.
// The route dispatches in-process in Bun (no Lambda name), and the tests poll
// the job row the way the SPA does.

import { eq } from "drizzle-orm";
import {
  artworks as artworksTable,
  catalogueCollaborators as collaboratorsTable,
  pdfImports as pdfImportsTable,
} from "@arcula/db";
import type { PdfImportRead } from "@arcula/shared";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { closeDb, db } from "../src/db";
import { configurePdfImportWorker } from "../src/pdfImport/dispatch";
import type { CompletionRequest } from "../src/pdfImport/openRouter";
import { pdfChunkStateSchema } from "../src/pdfImport/analyze";
import { handler } from "../src/lambda";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

interface Account {
  cookies: string;
  userId: string;
}

const transcript = [
  "--- page 1 ---",
  "Ana Ruiz | Study in Red | 1950",
  "Oil on canvas",
].join("\n");

let modelResponses: string[] = [];
let calls: CompletionRequest[] = [];

const complete = vi.fn((request: CompletionRequest) => {
  calls.push(request);
  const next = modelResponses.shift();
  if (next === undefined) {
    return Promise.reject(new Error("No model response queued"));
  }
  return Promise.resolve({ content: next });
});

beforeEach(() => {
  modelResponses = [];
  calls = [];
  complete.mockClear();
  configurePdfImportWorker({ complete, retryDelayMs: 0 });
});

afterEach(() => {
  configurePdfImportWorker({});
});

afterAll(async () => {
  await closeDb();
});

const createJob = async (
  account: Account,
  catalogueId: string,
  pageCount = 1,
): Promise<PdfImportRead> => {
  const res = await req(
    "POST",
    `/api/v1/catalogues/${catalogueId}/import/pdf`,
    {
      cookies: account.cookies,
      body: { fileName: "catalogue.pdf", pageCount },
    },
  );
  expect(res.status).toBe(201);
  return await json<PdfImportRead>(res);
};

const analyze = async (
  account: Account,
  catalogueId: string,
  jobId: string,
): Promise<Response> =>
  req("POST", `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}/analyze`, {
    cookies: account.cookies,
    body: {
      transcript,
      candidates: [],
    },
  });

const confirm = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  rows: unknown[],
): Promise<Response> =>
  req("POST", `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}/confirm`, {
    cookies: account.cookies,
    body: { rows },
  });

const waitForJob = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  status: PdfImportRead["status"],
): Promise<PdfImportRead> => {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const res = await req(
      "GET",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}`,
      { cookies: account.cookies },
    );
    expect(res.status).toBe(200);
    const job = await json<PdfImportRead>(res);
    if (job.status === status) return job;
    if (Date.now() > deadline) {
      throw new Error(
        `The job stayed ${job.status}; expected ${status}. ${job.error ?? ""}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const modelRow = (row: Record<string, unknown>): string =>
  JSON.stringify({ artworks: [row] });

describe("the PDF import lifecycle", () => {
  it("create → analyze → ready → confirm lands Published works owned by the Catalogue owner", async () => {
    const owner = await freshUser("pdf-owner");
    const catalogueId = await makeCatalogue(owner.userId, {
      kind: "collection",
      name: "The Collection",
      // Collection defaults already disable Serie and Condition; Notes is on,
      // so this deviation proves a member's own choice is honoured too.
      artworkFields: { notes: false },
    });

    const created = await createJob(owner, catalogueId);
    expect(created.status).toBe("uploading");
    expect(created.expiresAt.seconds).toBeGreaterThan(
      created.createdAt.seconds,
    );
    expect(created.chunks).toEqual([]);

    modelResponses = [
      modelRow({
        title: "Study in Red",
        artistName: "Ana Ruiz",
        serie: "Rojo",
        condition: "Good",
        notes: "Signed lower right",
        medium: "Oil on canvas",
        acquisitionDate: "2024-05-06",
        sourcePages: [1],
      }),
    ];

    const analyzed = await analyze(owner, catalogueId, created.id);
    expect(analyzed.status).toBe(202);
    expect((await json<PdfImportRead>(analyzed)).status).toBe("analyzing");

    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    expect(ready.chunks).toEqual([
      { index: 0, fromPage: 1, toPage: 1, status: "succeeded" },
    ]);
    expect(ready.result?.rows).toHaveLength(1);
    expect(ready.result?.rows[0].values.title).toBe("Study in Red");
    expect(ready.result?.rows[0].values.artistName).toBe("Ana Ruiz");
    // A Collection disables Serie and Condition, and this collection turned
    // Notes off: the PDF carried all three, so all three are named.
    expect(ready.result?.skippedFields).toEqual([
      "serie",
      "notes",
      "condition",
    ]);
    expect(ready.result?.rows[0].values.serie).toBeUndefined();
    expect(ready.result?.rows[0].values.notes).toBeUndefined();

    const rows = (ready.result?.rows ?? []).map((row) => ({
      ...row.values,
      rowId: row.rowId,
      sourcePages: row.sourcePages,
    }));
    const confirmed = await confirm(owner, catalogueId, created.id, rows);
    expect(confirmed.status).toBe(202);

    const imported = await waitForJob(
      owner,
      catalogueId,
      created.id,
      "imported",
    );
    expect(imported.confirmProgress).toEqual({
      completed: 1,
      total: 1,
      inserted: 1,
      rejected: 0,
    });
    expect(imported.importedAt).toBeDefined();

    const landed = await db
      .select()
      .from(artworksTable)
      .where(eq(artworksTable.catalogueId, catalogueId));
    expect(landed).toHaveLength(1);
    expect(landed[0]).toMatchObject({
      title: "Study in Red",
      artistName: "Ana Ruiz",
      status: "published",
      // ADR-0004: the work belongs to the catalogue's owner, not the caller.
      userId: owner.userId,
      catalogueId,
    });
    // A disabled field never reaches the row.
    expect(landed[0].serie).toBeNull();
    expect(landed[0].notes).toBeNull();

    // A redelivered confirmation replays the saved ids: still one work, not
    // two, because the worker skips an artwork id that already exists.
    await db
      .update(pdfImportsTable)
      .set({ status: "confirming" })
      .where(eq(pdfImportsTable.id, created.id));
    await handler({
      type: "pdf-import",
      action: "confirm",
      jobId: created.id,
    });
    const afterReplay = await db
      .select({ id: artworksTable.id })
      .from(artworksTable)
      .where(eq(artworksTable.catalogueId, catalogueId));
    expect(afterReplay).toHaveLength(1);
  });

  it("prefills a Portfolio's name for a blank artist and strips its disabled acquisition fields", async () => {
    const owner = await freshUser("pdf-portfolio");
    const catalogueId = await makeCatalogue(owner.userId, {
      kind: "portfolio",
      name: "Ana Ruiz",
    });

    const created = await createJob(owner, catalogueId);
    modelResponses = [
      modelRow({
        title: "Untitled Study",
        acquisitionDate: "2024-05-06",
        sourcePages: [1],
      }),
    ];

    const analyzed = await analyze(owner, catalogueId, created.id);
    expect(analyzed.status).toBe(202);
    const ready = await waitForJob(owner, catalogueId, created.id, "ready");

    expect(ready.result?.rows[0].values.artistName).toBe("Ana Ruiz");
    expect(ready.result?.rows[0].values.acquisitionDate).toBeUndefined();
    expect(ready.result?.skippedFields).toContain("acquisitionDate");
  });
});

describe("the daily analysis quota", () => {
  it("allows the twentieth analysis, refuses the twenty-first, and does not charge Confirm", async () => {
    const owner = await freshUser("pdf-quota");
    const catalogueA = await makeCatalogue(owner.userId, {
      name: "Quota A",
    });
    const catalogueB = await makeCatalogue(owner.userId, {
      name: "Quota B",
    });

    // Nineteen jobs already created today. They are imported, so they do not
    // hold either catalogue's active slot.
    const now = new Date();
    await db.insert(pdfImportsTable).values(
      Array.from({ length: 19 }, () => ({
        id: uuid(),
        userId: owner.userId,
        catalogueId: catalogueA,
        fileName: "earlier.pdf",
        pageCount: 1,
        status: "imported",
        chunks: { transcript: "", chunks: [] },
        candidates: [],
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 7 * 86_400_000),
      })),
    );

    // The twentieth job's analysis counts its own row: 20 is allowed.
    const first = await createJob(owner, catalogueA);
    modelResponses = [
      modelRow({ title: "Twentieth", artistName: "Ana", sourcePages: [1] }),
    ];
    expect((await analyze(owner, catalogueA, first.id)).status).toBe(202);
    const ready = await waitForJob(owner, catalogueA, first.id, "ready");

    // A second, separate catalogue: one active job per (account, catalogue),
    // but the quota is per account. This job's analysis is the twenty-first.
    const second = await createJob(owner, catalogueB);
    const refused = await analyze(owner, catalogueB, second.id);
    expect(refused.status).toBe(429);
    const body = await err(refused);
    expect(body.code).toBe("rate-limited");
    expect(body.message).toContain("20 PDF imports in a day");
    expect(body.details.allowance).toBe(20);
    expect(body.details.windowSeconds).toBe(86_400);
    expect(typeof body.details.resetAt).toBe("string");

    // Confirm is not another analysis: the exhausted account can still land
    // the twentieth job's reviewed row.
    const rows = (ready.result?.rows ?? []).map((row) => ({
      ...row.values,
      rowId: row.rowId,
    }));
    expect((await confirm(owner, catalogueA, first.id, rows)).status).toBe(202);
    const imported = await waitForJob(owner, catalogueA, first.id, "imported");
    expect(imported.confirmProgress?.completed).toBe(1);
  });
});

describe("job isolation", () => {
  it("answers not-found to a fellow collaborator and forbidden to a stranger", async () => {
    const owner = await freshUser("pdf-isolation-owner");
    const collaborator = await freshUser("pdf-isolation-collab");
    const stranger = await freshUser("pdf-isolation-stranger");
    const catalogueId = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId, userId: collaborator.userId });

    const job = await createJob(owner, catalogueId);

    const collabRead = await req(
      "GET",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}`,
      { cookies: collaborator.cookies },
    );
    expect(collabRead.status).toBe(404);
    expect((await err(collabRead)).code).toBe("not-found");

    const strangerRead = await req(
      "GET",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}`,
      { cookies: stranger.cookies },
    );
    expect(strangerRead.status).toBe(403);
    expect((await err(strangerRead)).code).toBe("forbidden");
  });
});

describe("the Lambda's internal event", () => {
  it("runs the worker without touching the gateway path", async () => {
    const owner = await freshUser("pdf-lambda");
    const catalogueId = await makeCatalogue(owner.userId);
    const jobId = uuid();
    const now = new Date();
    await db.insert(pdfImportsTable).values({
      id: jobId,
      userId: owner.userId,
      catalogueId,
      fileName: "catalogue.pdf",
      pageCount: 1,
      status: "analyzing",
      chunks: pdfChunkStateSchema.parse({
        transcript,
        chunks: [{ index: 0, fromPage: 1, toPage: 1, status: "pending" }],
      }),
      candidates: [],
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + 7 * 86_400_000),
    });
    modelResponses = [
      modelRow({
        title: "From the event",
        artistName: "Ana",
        sourcePages: [1],
      }),
    ];

    // A gateway-shaped event with `rawPath` absent would throw in `new URL`;
    // the internal guard must answer 202 and move the row.
    const result = await handler({
      type: "pdf-import",
      action: "analyze",
      jobId,
    });
    expect(result.statusCode).toBe(202);

    const [row] = await db
      .select()
      .from(pdfImportsTable)
      .where(eq(pdfImportsTable.id, jobId));
    expect(row.status).toBe("ready");
    expect(calls).toHaveLength(1);
  });
});
