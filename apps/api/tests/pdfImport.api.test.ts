// API integration: PDF import against the real database.
//
// Only the outbound OpenRouter transport is faked — the injected `Complete`
// seam — so every other fact is real: the job row, the quota count, the
// merge, the catalogue adaptation and the confirmed artworks in Postgres.
// The route dispatches in-process in Bun (no Lambda name), and the tests poll
// the job row the way the SPA does.

import { asc, count, eq } from "drizzle-orm";
import {
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
  artworks as artworksTable,
  catalogueCollaborators as collaboratorsTable,
  pdfImports as pdfImportsTable,
} from "@arcula/db";
import type {
  PdfCandidate,
  PdfImportPresignResponse,
  PdfImportRead,
} from "@arcula/shared";
import sharp from "sharp";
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
import {
  finalPhotoKey,
  finalPhotoPrefix,
  parseMediaKey,
  stagedJobPrefix,
} from "../src/media/keys";
import { listObjects, readObject } from "../src/storage";
import { configurePdfImportWorker } from "../src/pdfImport/dispatch";
import type { CompletionRequest } from "../src/pdfImport/openRouter";
import { pdfChunkStateSchema } from "../src/pdfImport/analyze";
import { handler } from "../src/lambda";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeCatalogue, makeJpeg } from "./helpers/fixtures";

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

const modelComplete = (request: CompletionRequest) => {
  calls.push(request);
  const next = modelResponses.shift();
  if (next === undefined) {
    return Promise.reject(new Error("No model response queued"));
  }
  return Promise.resolve({ content: next });
};

const complete = vi.fn(modelComplete);

beforeEach(() => {
  modelResponses = [];
  calls = [];
  complete.mockReset();
  complete.mockImplementation(modelComplete);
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
      body: { fileName: "catalogue.pdf", fileSize: 1024, pageCount },
    },
  );
  expect(res.status).toBe(201);
  return await json<PdfImportRead>(res);
};

const analyze = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  body: Record<string, unknown> = { transcript, candidates: [] },
): Promise<Response> =>
  req("POST", `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}/analyze`, {
    cookies: account.cookies,
    body,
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

interface UploadDeclaration {
  entryId: string;
  contentType: string;
  size: number;
  name: string;
  variant?: "square_sm";
}

const presign = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  entries: UploadDeclaration[],
): Promise<Response> =>
  req("POST", `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}/presign`, {
    cookies: account.cookies,
    body: { entries },
  });

/** The browser's half of the batch: a real PUT to every presigned target. */
const putTargets = async (
  targets: PdfImportPresignResponse,
  bytes: Map<string, Uint8Array<ArrayBuffer>>,
): Promise<void> => {
  for (const target of targets) {
    const body = bytes.get(`${target.entryId}/${target.variant ?? "original"}`);
    if (body === undefined) throw new Error("No bytes queued for a target");
    const put = await fetch(target.uploadUrl, {
      method: "PUT",
      headers: target.headers,
      body,
    });
    expect(put.ok).toBe(true);
  }
};

const makeThumbnail = async (): Promise<Uint8Array<ArrayBuffer>> =>
  Uint8Array.from(
    await sharp({
      create: {
        width: 400,
        height: 400,
        channels: 3,
        // Deliberately red: the source photo is blue, so a copied thumbnail
        // is visibly the wrong square_sm.
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .webp()
      .toBuffer(),
  );

/** Stage one textless page's render and answer the key the worker will read. */
const stageRender = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  entryId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> => {
  const res = await presign(account, catalogueId, jobId, [
    {
      entryId,
      contentType: "image/jpeg",
      size: bytes.byteLength,
      name: "page.jpg",
    },
  ]);
  expect(res.status).toBe(200);
  const targets = await json<PdfImportPresignResponse>(res);
  await putTargets(targets, new Map([[`${entryId}/original`, bytes]]));
  const target = targets[0];
  if (target === undefined) throw new Error("The presign answered no target");
  return target.key;
};

/** The user message's text, for a born-digital request. */
const userText = (request: CompletionRequest): string => {
  const content = request.messages[1]?.content;
  return typeof content === "string" ? content : "";
};

/** Every image part of a multimodal request, as its data URL. */
const userImages = (request: CompletionRequest): string[] => {
  const content = request.messages[1]?.content;
  if (content === undefined || typeof content === "string") return [];
  return content
    .filter((part) => part.type === "image_url")
    .map((part) => part.image_url.url);
};

const candidateOn = (
  entryId: string,
  page: number,
  y: number,
): PdfCandidate => ({
  entryId,
  name: `${entryId}.jpg`,
  page,
  bounds: { x: 100, y, width: 300, height: 200 },
  width: 800,
  height: 600,
  fullPage: false,
});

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

  it("persists the file identity and the dropped-candidate count across a read", async () => {
    const owner = await freshUser("pdf-reload-facts");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    expect(created.fileSize).toBe(1024);
    expect(created.droppedCandidateCount).toBe(0);

    modelResponses = [
      modelRow({
        title: "Study in Red",
        artistName: "Ana Ruiz",
        sourcePages: [1],
      }),
    ];
    const analyzed = await analyze(owner, catalogueId, created.id, {
      transcript,
      candidates: [],
      droppedCandidateCount: 7,
    });
    expect(analyzed.status).toBe(202);
    await waitForJob(owner, catalogueId, created.id, "ready");

    // The reload read is the one Review hydrates from: both facts are on it.
    const reread = await req(
      "GET",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}`,
      { cookies: owner.cookies },
    );
    const job = await json<PdfImportRead>(reread);
    expect(job.fileSize).toBe(1024);
    expect(job.droppedCandidateCount).toBe(7);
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

describe("live analysis progress", () => {
  it("persists each chunk's outcome so the read step can advance", async () => {
    const owner = await freshUser("pdf-progress");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId, 41);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let completed = 0;
    complete.mockImplementation(async () => {
      completed += 1;
      const attempt = completed;
      if (attempt > 1) await gate;
      return {
        content: modelRow({
          title: `Work ${attempt}`,
          artistName: "Ana Ruiz",
          sourcePages: [1],
        }),
      };
    });

    const analyzed = await analyze(owner, catalogueId, created.id);
    expect(analyzed.status).toBe(202);

    // The first chunk is written while the second model call is still in
    // flight: the plan names the next pending window instead of waiting for
    // every chunk to finish.
    const deadline = Date.now() + 8_000;
    let inFlight: PdfImportRead | undefined;
    for (;;) {
      const res = await req(
        "GET",
        `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}`,
        { cookies: owner.cookies },
      );
      const current = await json<PdfImportRead>(res);
      inFlight = current;
      if (current.chunks[0]?.status === "succeeded") break;
      if (Date.now() > deadline) {
        throw new Error(`No chunk progress: ${current.status}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (inFlight === undefined) throw new Error("No job read");
    expect(inFlight.status).toBe("analyzing");
    expect(inFlight.chunks.map((chunk) => chunk.status)).toEqual([
      "succeeded",
      "pending",
      "pending",
    ]);
    expect(inFlight.chunks[1]).toMatchObject({ fromPage: 20, toPage: 39 });

    release();
    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    expect(ready.chunks.map((chunk) => chunk.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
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
        chunks: { fileSize: 1024, transcript: "", chunks: [] },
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
        fileSize: 1024,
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

    // Retry is an internal action too: the same guard must accept it rather
    // than fall through to a gateway request with no `rawPath`.
    const retried = await handler({
      type: "pdf-import",
      action: "retry",
      jobId: uuid(),
    });
    expect(retried.statusCode).toBe(202);
  });
});

describe("candidate photos", () => {
  it("links a photo on each page of one work, promotes only the kept ones and sweeps the job prefix", async () => {
    const owner = await freshUser("pdf-photos");
    const catalogueId = await makeCatalogue(owner.userId, {
      kind: "collection",
      name: "The Collection",
    });

    const created = await createJob(owner, catalogueId, 2);
    const pOne = `photo${uuid().slice(0, 12)}`;
    const pTwo = `photo${uuid().slice(0, 12)}`;
    const pTray = `tray${uuid().slice(0, 12)}`;

    const sourceBlue = await makeJpeg(800, 600, { r: 40, g: 90, b: 200 });
    const sourceGreen = await makeJpeg(800, 600, { r: 40, g: 150, b: 60 });
    const sourceTray = await makeJpeg(800, 600, { r: 220, g: 180, b: 40 });
    const thumbnail = await makeThumbnail();

    const presigned = await presign(owner, catalogueId, created.id, [
      {
        entryId: pOne,
        contentType: "image/jpeg",
        size: sourceBlue.byteLength,
        name: "one.jpg",
      },
      {
        entryId: pOne,
        contentType: "image/webp",
        size: thumbnail.byteLength,
        name: "one-square.webp",
        variant: "square_sm",
      },
      {
        entryId: pTwo,
        contentType: "image/jpeg",
        size: sourceGreen.byteLength,
        name: "two.jpg",
      },
      {
        entryId: pTray,
        contentType: "image/jpeg",
        size: sourceTray.byteLength,
        name: "tray.jpg",
      },
    ]);
    expect(presigned.status).toBe(200);
    const targets = await json<PdfImportPresignResponse>(presigned);
    const prefix = stagedJobPrefix(owner.userId, catalogueId, created.id);
    for (const target of targets)
      expect(target.key.startsWith(prefix)).toBe(true);
    expect(targets.find((target) => target.variant === "square_sm")?.key).toBe(
      `${prefix}${pOne}_square_sm.webp`,
    );

    await putTargets(
      targets,
      new Map([
        [`${pOne}/original`, sourceBlue],
        [`${pOne}/square_sm`, thumbnail],
        [`${pTwo}/original`, sourceGreen],
        [`${pTray}/original`, sourceTray],
      ]),
    );

    modelResponses = [
      modelRow({
        title: "Study in Red",
        artistName: "Ana Ruiz",
        sourcePages: [1, 2],
      }),
    ];
    const analyzed = await analyze(owner, catalogueId, created.id, {
      transcript,
      candidates: [
        candidateOn(pOne, 1, 100),
        // The work's second page carries its own single photo; a third-page
        // candidate belongs to no page the work maps to and stays in the tray.
        candidateOn(pTwo, 2, 100),
        candidateOn(pTray, 3, 100),
      ],
      pageText: [
        {
          page: 1,
          width: 1_000,
          height: 1_000,
          lines: [
            {
              text: "Study in Red, 1950",
              x: 100,
              y: 50,
              width: 160,
              height: 20,
            },
          ],
        },
      ],
    });
    expect(analyzed.status).toBe(202);

    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    expect(ready.result?.rows[0].photos).toEqual([pOne, pTwo]);

    const rows = (ready.result?.rows ?? []).map((row) => ({
      ...row.values,
      rowId: row.rowId,
      sourcePages: row.sourcePages,
      photos: (row.photos ?? []).map((entryId) => ({ entryId })),
    }));
    expect((await confirm(owner, catalogueId, created.id, rows)).status).toBe(
      202,
    );
    const imported = await waitForJob(
      owner,
      catalogueId,
      created.id,
      "imported",
    );
    expect(imported.importedAt).toBeDefined();

    const [artwork] = await db
      .select()
      .from(artworksTable)
      .where(eq(artworksTable.catalogueId, catalogueId));
    expect(artwork).toBeDefined();

    // The two kept photos each land as the original plus the six WebP
    // variants; the tray candidate lands nowhere.
    for (const entryId of [pOne, pTwo]) {
      const finals = await listObjects(
        finalPhotoPrefix(owner.userId, catalogueId, artwork.id, entryId),
      );
      expect(finals).toHaveLength(7);
      const keys = finals
        .map((key) => parseMediaKey(key))
        .map((parsed) => (parsed?.kind === "final" ? parsed.key : null));
      expect(keys.sort()).toEqual(
        [
          "original",
          "xxlarge",
          "xlarge",
          "square_lg",
          "square_sm",
          "large",
          "medium",
        ].sort(),
      );
    }
    expect(
      await listObjects(
        finalPhotoPrefix(owner.userId, catalogueId, artwork.id, pTray),
      ),
    ).toEqual([]);

    // The review thumbnail was not promoted: the final square_sm decodes to
    // the blue source, not the poisoned red preview.
    const square = await readObject(
      finalPhotoKey(
        owner.userId,
        catalogueId,
        artwork.id,
        pOne,
        "square_sm",
        "webp",
      ),
    );
    const { data } = await sharp(square.bytes)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[2]).toBeGreaterThan(data[0]);

    const photos = await db
      .select()
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.artworkId, artwork.id))
      .orderBy(asc(artworkPhotosTable.order));
    expect(photos.map((photo) => photo.id)).toEqual([pOne, pTwo]);
    expect(photos.map((photo) => photo.order)).toEqual([0, 1]);
    expect(photos.map((photo) => photo.name)).toEqual([
      `${pOne}.jpg`,
      `${pTwo}.jpg`,
    ]);

    const variants = await db
      .select({ key: artworkPhotoVariantsTable.key })
      .from(artworkPhotoVariantsTable)
      .where(eq(artworkPhotoVariantsTable.parentId, pOne));
    expect(variants.map((variant) => variant.key).sort()).toEqual(
      [
        "original",
        "xxlarge",
        "xlarge",
        "square_lg",
        "square_sm",
        "large",
        "medium",
      ].sort(),
    );

    // Every staged object under the job is gone: both promoted originals, the
    // review thumbnail, the tray candidate and any scanned page render.
    expect(
      await listObjects(stagedJobPrefix(owner.userId, catalogueId, created.id)),
    ).toEqual([]);
  });

  it("refuses a photo that is not one of the import's candidates", async () => {
    const owner = await freshUser("pdf-photo-forged");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    modelResponses = [
      modelRow({ title: "Study", artistName: "Ana", sourcePages: [1] }),
    ];
    await analyze(owner, catalogueId, created.id);
    const ready = await waitForJob(owner, catalogueId, created.id, "ready");

    const rows = (ready.result?.rows ?? []).map((row) => ({
      ...row.values,
      rowId: row.rowId,
      photos: [{ entryId: "notacandidate" }],
    }));
    const refused = await confirm(owner, catalogueId, created.id, rows);
    expect(refused.status).toBe(400);
    expect((await err(refused)).code).toBe("validation");
  });
});

describe("the batch presign", () => {
  it("refuses a bad type, a bad size, a duplicate target, a stranger and a closed job", async () => {
    const owner = await freshUser("pdf-presign-owner");
    const collaborator = await freshUser("pdf-presign-collab");
    const catalogueId = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId, userId: collaborator.userId });
    const created = await createJob(owner, catalogueId);
    const entry = (label: string) => `${label}${uuid().slice(0, 10)}`;

    const badType = await presign(owner, catalogueId, created.id, [
      {
        entryId: entry("upload"),
        contentType: "application/pdf",
        size: 10,
        name: "x.pdf",
      },
    ]);
    expect(badType.status).toBe(400);

    const badSize = await presign(owner, catalogueId, created.id, [
      {
        entryId: entry("upload"),
        contentType: "image/jpeg",
        size: 0,
        name: "x.jpg",
      },
    ]);
    expect(badSize.status).toBe(400);

    const same = entry("dupe");
    const duplicate = await presign(owner, catalogueId, created.id, [
      { entryId: same, contentType: "image/jpeg", size: 10, name: "a.jpg" },
      { entryId: same, contentType: "image/jpeg", size: 10, name: "b.jpg" },
    ]);
    expect(duplicate.status).toBe(400);

    const stranger = await presign(collaborator, catalogueId, created.id, [
      {
        entryId: entry("upload"),
        contentType: "image/jpeg",
        size: 10,
        name: "x.jpg",
      },
    ]);
    expect(stranger.status).toBe(404);

    await db
      .update(pdfImportsTable)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pdfImportsTable.id, created.id));
    const expired = await presign(owner, catalogueId, created.id, [
      {
        entryId: entry("upload"),
        contentType: "image/jpeg",
        size: 10,
        name: "x.jpg",
      },
    ]);
    expect(expired.status).toBe(409);

    await db
      .update(pdfImportsTable)
      .set({
        expiresAt: new Date(Date.now() + 86_400_000),
        status: "analyzing",
      })
      .where(eq(pdfImportsTable.id, created.id));
    const closed = await presign(owner, catalogueId, created.id, [
      {
        entryId: entry("upload"),
        contentType: "image/jpeg",
        size: 10,
        name: "x.jpg",
      },
    ]);
    expect(closed.status).toBe(409);
  });
});

describe("scanned pages", () => {
  it("reads a fully scanned document with an empty transcript", async () => {
    const owner = await freshUser("pdf-scan-no-text");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId, 1);
    const scanEntry = `scan${uuid().slice(0, 10)}`;
    const render = await makeJpeg(1600, 1200, { r: 90, g: 60, b: 30 });
    const key = await stageRender(
      owner,
      catalogueId,
      created.id,
      scanEntry,
      render,
    );

    modelResponses = [
      modelRow({
        title: "Only an image",
        artistName: "Ana Ruiz",
        sourcePages: [1],
      }),
    ];
    const analyzed = await analyze(owner, catalogueId, created.id, {
      transcript: "",
      candidates: [],
      scannedPages: [1],
      scannedPageRenders: [
        { entryId: scanEntry, page: 1, key, width: 1600, height: 1200 },
      ],
    });
    expect(analyzed.status).toBe(202);

    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    expect(ready.result?.rows[0].values.title).toBe("Only an image");
    expect(userImages(calls[0])).toEqual([
      `data:image/jpeg;base64,${Buffer.from(render).toString("base64")}`,
    ]);
  });

  it("reads a textless page as vision input and never auto-assigns it", async () => {
    const owner = await freshUser("pdf-scan-vision");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId, 2);
    const scanEntry = `scan${uuid().slice(0, 10)}`;
    const render = await makeJpeg(1600, 1200, { r: 12, g: 34, b: 56 });
    const key = await stageRender(
      owner,
      catalogueId,
      created.id,
      scanEntry,
      render,
    );
    const scan = {
      entryId: scanEntry,
      page: 2,
      key,
      width: 1600,
      height: 1200,
    };

    modelResponses = [
      modelRow({
        title: "From the page image",
        artistName: "Ana Ruiz",
        sourcePages: [2],
      }),
    ];
    const analyzed = await analyze(owner, catalogueId, created.id, {
      transcript,
      candidates: [],
      scannedPages: [2],
      scannedPageRenders: [scan],
    });
    expect(analyzed.status).toBe(202);

    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    // The scan is its own population: addressable, never a candidate.
    expect(ready.scans).toEqual([scan]);
    expect(ready.candidates).toEqual([]);
    expect(ready.result?.rows).toHaveLength(1);
    expect(ready.result?.rows[0].values.title).toBe("From the page image");
    expect(ready.result?.rows[0].photos).toEqual([]);

    // The render travelled as an image part, anchored by its page number,
    // with the staged bytes, not a URL the worker would have to fetch.
    expect(calls).toHaveLength(1);
    expect(userImages(calls[0])).toEqual([
      `data:image/jpeg;base64,${Buffer.from(render).toString("base64")}`,
    ]);
    const content = calls[0].messages[1]?.content;
    expect(Array.isArray(content)).toBe(true);
    if (!Array.isArray(content)) throw new Error("Expected a multimodal turn");
    expect(content).toContainEqual({
      type: "text",
      text: "Page 2 (scanned image)",
    });
  });

  it("lets a scan move into a row and refuses an id that is neither a candidate nor a scan", async () => {
    const owner = await freshUser("pdf-scan-confirm");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId, 2);
    const scanEntry = `scan${uuid().slice(0, 10)}`;
    const render = await makeJpeg(1600, 1200, { r: 30, g: 60, b: 90 });
    const key = await stageRender(
      owner,
      catalogueId,
      created.id,
      scanEntry,
      render,
    );

    modelResponses = [
      modelRow({
        title: "Scanned work",
        artistName: "Ana Ruiz",
        sourcePages: [2],
      }),
    ];
    await analyze(owner, catalogueId, created.id, {
      transcript,
      candidates: [],
      scannedPages: [2],
      scannedPageRenders: [
        { entryId: scanEntry, page: 2, key, width: 1600, height: 1200 },
      ],
    });
    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    const row = ready.result?.rows[0];
    if (row === undefined) throw new Error("Expected a review row");

    const forged = await confirm(owner, catalogueId, created.id, [
      {
        ...row.values,
        rowId: row.rowId,
        photos: [{ entryId: `forged${uuid().slice(0, 8)}` }],
      },
    ]);
    expect(forged.status).toBe(400);
    expect((await err(forged)).code).toBe("validation");

    const accepted = await confirm(owner, catalogueId, created.id, [
      {
        ...row.values,
        rowId: row.rowId,
        photos: [{ entryId: scanEntry }],
      },
    ]);
    expect(accepted.status).toBe(202);
    await waitForJob(owner, catalogueId, created.id, "imported");

    const [artwork] = await db
      .select()
      .from(artworksTable)
      .where(eq(artworksTable.catalogueId, catalogueId));
    expect(artwork).toBeDefined();
    const photos = await db
      .select()
      .from(artworkPhotosTable)
      .where(eq(artworkPhotosTable.artworkId, artwork.id));
    expect(photos.map((photo) => photo.id)).toEqual([scanEntry]);
    expect(photos[0]?.name).toBe("Page 2 scan");
    const finals = await listObjects(
      finalPhotoPrefix(owner.userId, catalogueId, artwork.id, scanEntry),
    );
    expect(finals).toHaveLength(7);
  });
  it("refuses to read a render keyed outside the job's staging prefix", async () => {
    const owner = await freshUser("pdf-scan-forged-key");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId, 1);
    const entryId = `scan${uuid().slice(0, 10)}`;

    modelResponses = [
      modelRow({ title: "Should never be read", sourcePages: [1] }),
    ];
    await analyze(owner, catalogueId, created.id, {
      transcript,
      candidates: [],
      scannedPages: [1],
      scannedPageRenders: [
        {
          entryId,
          page: 1,
          // Another uploader's prefix: the worker must not read it with its
          // own credentials and ship the bytes to the model.
          key: `staging/someoneelse/${catalogueId}/${created.id}/page.jpg`,
          width: 100,
          height: 100,
        },
      ],
    });

    const failed = await waitForJob(owner, catalogueId, created.id, "failed");
    expect(failed.error).toContain("outside the import's staging prefix");
    expect(calls).toHaveLength(0);
  });
});
describe("a partial analysis and its retry", () => {
  it("keeps the succeeded rows, retries only the failed range, merges without duplicating and claims no quota", async () => {
    const owner = await freshUser("pdf-retry");
    const catalogueId = await makeCatalogue(owner.userId, {
      kind: "collection",
      name: "The Collection",
    });
    const created = await createJob(owner, catalogueId, 21);

    const candidateEntry = `photo${uuid().slice(0, 10)}`;
    const source = await makeJpeg(800, 600, { r: 40, g: 90, b: 200 });
    const presigned = await presign(owner, catalogueId, created.id, [
      {
        entryId: candidateEntry,
        contentType: "image/jpeg",
        size: source.byteLength,
        name: "study.jpg",
      },
    ]);
    expect(presigned.status).toBe(200);
    await putTargets(
      await json<PdfImportPresignResponse>(presigned),
      new Map([[`${candidateEntry}/original`, source]]),
    );

    const boundaryTranscript = [
      "--- page 19 ---",
      "Ana Ruiz | Study in Red | 1950",
      "--- page 20 ---",
      "Ana Ruiz | Study in Red | 1950",
      "--- page 21 ---",
      "Luis Soto | Night | 1960",
    ].join("\n");

    const rowOnBoundary = {
      title: "Study in Red",
      artistName: "Ana Ruiz",
      sourcePages: [19, 20],
    };
    // The retried window sees the same work on the shared page, plus one
    // work only page 21 states.
    const rowOnBoundaryAgain = {
      title: " study in red ",
      artistName: "ANA RUIZ",
      sourcePages: [20, 21],
    };
    const rowOnLastPage = {
      title: "Night",
      artistName: "Luis Soto",
      sourcePages: [21],
    };

    let attempt = 0;
    complete.mockImplementation((request: CompletionRequest) => {
      calls.push(request);
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve({ content: modelRow(rowOnBoundary) });
      }
      if (attempt === 2) {
        // A non-transient failure: one attempt, then the chunk is failed.
        return Promise.reject(new Error("the model fell over"));
      }
      return Promise.resolve({
        content: JSON.stringify({
          artworks: [rowOnBoundaryAgain, rowOnLastPage],
        }),
      });
    });

    const analyzed = await analyze(owner, catalogueId, created.id, {
      transcript: boundaryTranscript,
      candidates: [candidateOn(candidateEntry, 19, 100)],
      pageText: [
        {
          page: 19,
          width: 1_000,
          height: 1_000,
          lines: [
            {
              text: "Study in Red, 1950",
              x: 100,
              y: 50,
              width: 160,
              height: 20,
            },
          ],
        },
      ],
    });
    expect(analyzed.status).toBe(202);

    const ready = await waitForJob(owner, catalogueId, created.id, "ready");
    expect(ready.chunks.map((chunk) => chunk.status)).toEqual([
      "succeeded",
      "failed",
    ]);
    expect(ready.result?.failedPageRanges).toEqual([
      { fromPage: 20, toPage: 21 },
    ]);
    expect(ready.result?.rows).toHaveLength(1);
    const survivingRowId = ready.result?.rows[0]?.rowId;
    expect(ready.result?.rows[0]?.photos).toEqual([candidateEntry]);

    // Put the account over the daily allowance: a retry that claimed a slot
    // would now be refused.
    const now = new Date();
    await db.insert(pdfImportsTable).values(
      Array.from({ length: 20 }, () => ({
        id: uuid(),
        userId: owner.userId,
        catalogueId,
        fileName: "earlier.pdf",
        pageCount: 1,
        status: "imported" as const,
        chunks: { fileSize: 1024, transcript: "", chunks: [] },
        candidates: [],
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 7 * 86_400_000),
      })),
    );
    const countJobs = async (): Promise<number> => {
      const [row] = await db
        .select({ n: count() })
        .from(pdfImportsTable)
        .where(eq(pdfImportsTable.userId, owner.userId));
      return Number(row?.n ?? 0);
    };
    expect(await countJobs()).toBe(21);

    const retried = await req(
      "POST",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}/retry`,
      { cookies: owner.cookies },
    );
    expect(retried.status).toBe(202);
    const after = await waitForJob(owner, catalogueId, created.id, "ready");

    // Only the failed window re-ran: one call for the first window, one
    // failed attempt and one successful retry for the second.
    expect(calls).toHaveLength(3);
    expect(userText(calls[2])).toContain("Pages 20–21");
    expect(userText(calls[2])).not.toContain("Pages 1–20");

    expect(after.result?.failedPageRanges).toEqual([]);
    expect(after.chunks.map((chunk) => chunk.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
    expect(after.result?.rows).toHaveLength(2);
    // The boundary work is one row, with its original id and photos intact.
    expect(after.result?.rows[0]?.rowId).toBe(survivingRowId);
    expect(after.result?.rows[0]?.values.title).toBe("Study in Red");
    expect(after.result?.rows[0]?.photos).toEqual([candidateEntry]);
    // The new work lands beside it with no auto-assigned photos.
    expect(after.result?.rows[1]?.values.title).toBe("Night");
    expect(after.result?.rows[1]?.photos).toEqual([]);
    expect(await countJobs()).toBe(21);
  });
});

describe("the maintenance sweep and a live import", () => {
  const stageOne = async (
    account: Account,
    catalogueId: string,
    jobId: string,
    entryId: string,
  ): Promise<void> => {
    const bytes = await makeJpeg(300, 300);
    const res = await presign(account, catalogueId, jobId, [
      {
        entryId,
        contentType: "image/jpeg",
        size: bytes.byteLength,
        name: "candidate.jpg",
      },
    ]);
    expect(res.status).toBe(200);
    await putTargets(
      await json<PdfImportPresignResponse>(res),
      new Map([[`${entryId}/original`, bytes]]),
    );
  };

  const sweep = async (
    account: Account,
    catalogueId: string,
  ): Promise<Response> =>
    req("POST", `/api/v1/catalogues/${catalogueId}/maintenance/sweep`, {
      cookies: account.cookies,
    });

  it("spares a live job's staged objects and deletes them once it is terminal", async () => {
    const owner = await freshUser("pdf-sweep");
    const catalogueId = await makeCatalogue(owner.userId);
    const live = await createJob(owner, catalogueId);
    const liveEntry = `live${uuid().slice(0, 10)}`;
    await stageOne(owner, catalogueId, live.id, liveEntry);

    const kept = await sweep(owner, catalogueId);
    expect(await json(kept)).toEqual({ swept: 0 });
    expect(
      await listObjects(stagedJobPrefix(owner.userId, catalogueId, live.id)),
    ).toHaveLength(1);

    await db
      .update(pdfImportsTable)
      .set({ status: "discarded" })
      .where(eq(pdfImportsTable.id, live.id));
    const discarded = await sweep(owner, catalogueId);
    expect(await json(discarded)).toEqual({ swept: 1 });
    expect(
      await listObjects(stagedJobPrefix(owner.userId, catalogueId, live.id)),
    ).toEqual([]);

    // The same protection ends for an imported job.
    const finished = await createJob(owner, catalogueId);
    const finishedEntry = `done${uuid().slice(0, 10)}`;
    await stageOne(owner, catalogueId, finished.id, finishedEntry);
    await db
      .update(pdfImportsTable)
      .set({ status: "imported" })
      .where(eq(pdfImportsTable.id, finished.id));
    expect(await json(await sweep(owner, catalogueId))).toEqual({ swept: 1 });
    expect(
      await listObjects(
        stagedJobPrefix(owner.userId, catalogueId, finished.id),
      ),
    ).toEqual([]);
  });
});
