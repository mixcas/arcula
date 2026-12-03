// API integration: resuming, isolating and discarding a PDF import.
//
// The real database and the real staging store carry every fact: a job row's
// active-ness, the uploader it names, the objects a discard sweeps and the
// quota row it keeps. Only the outbound model transport is irrelevant here —
// these cases never need an analysis to land a review.

import { eq } from "drizzle-orm";
import {
  catalogueCollaborators as collaboratorsTable,
  pdfImports as pdfImportsTable,
} from "@arcula/db";
import {
  pdfImportResultSchema,
  type PdfImportPresignResponse,
  type PdfImportRead,
} from "@arcula/shared";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "../src/db";
import { stagedArtworkPrefix, stagedJobPrefix } from "../src/media/keys";
import { pdfChunkStateSchema } from "../src/pdfImport/analyze";
import { runPdfImportJob } from "../src/pdfImport/worker";
import { listObjects } from "../src/storage";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeCatalogue, makeJpeg, stagePhoto } from "./helpers/fixtures";

interface Account {
  cookies: string;
  userId: string;
}

afterAll(async () => {
  await closeDb();
});

const createJob = async (
  account: Account,
  catalogueId: string,
): Promise<PdfImportRead> => {
  const res = await req(
    "POST",
    `/api/v1/catalogues/${catalogueId}/import/pdf`,
    {
      cookies: account.cookies,
      body: { fileName: "catalogue.pdf", fileSize: 1024, pageCount: 1 },
    },
  );
  expect(res.status).toBe(201);
  return await json<PdfImportRead>(res);
};

const activeJob = async (
  account: Account,
  catalogueId: string,
): Promise<Response> =>
  req("GET", `/api/v1/catalogues/${catalogueId}/import/pdf/active`, {
    cookies: account.cookies,
  });

/** Stage one real candidate object under the job's prefix, as the browser
 *  does: presign through the route, then a direct PUT. */
const stageCandidate = async (
  account: Account,
  catalogueId: string,
  jobId: string,
  entryId: string,
): Promise<void> => {
  const bytes = await makeJpeg(300, 300);
  const presign = await req(
    "POST",
    `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}/presign`,
    {
      cookies: account.cookies,
      body: {
        entries: [
          {
            entryId,
            contentType: "image/jpeg",
            size: bytes.byteLength,
            name: "candidate.jpg",
          },
        ],
      },
    },
  );
  expect(presign.status).toBe(200);
  const [target] = await json<PdfImportPresignResponse>(presign);
  const put = await fetch(target.uploadUrl, {
    method: "PUT",
    headers: target.headers,
    body: bytes,
  });
  expect(put.ok).toBe(true);
};

const rowOf = async (jobId: string) => {
  const [row] = await db
    .select()
    .from(pdfImportsTable)
    .where(eq(pdfImportsTable.id, jobId));
  return row;
};

const discard = async (
  account: Account,
  catalogueId: string,
  jobId: string,
): Promise<Response> =>
  req("DELETE", `/api/v1/catalogues/${catalogueId}/import/pdf/${jobId}`, {
    cookies: account.cookies,
  });

const setStatus = async (
  jobId: string,
  status: PdfImportRead["status"],
): Promise<void> => {
  await db
    .update(pdfImportsTable)
    .set({ status, updatedAt: new Date() })
    .where(eq(pdfImportsTable.id, jobId));
};

const quotaRows = async (userId: string): Promise<number> =>
  (
    await db
      .select({ id: pdfImportsTable.id })
      .from(pdfImportsTable)
      .where(eq(pdfImportsTable.userId, userId))
  ).length;

describe("the active PDF import", () => {
  it("answers each collaborator their own unfinished job in one Catalogue", async () => {
    const owner = await freshUser("resume-owner");
    const collaborator = await freshUser("resume-collab");
    const catalogueId = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId, userId: collaborator.userId });

    // Two members, one Catalogue, two independent imports at once.
    const ownersJob = await createJob(owner, catalogueId);
    const collaboratorsJob = await createJob(collaborator, catalogueId);
    expect(ownersJob.id).not.toBe(collaboratorsJob.id);

    const ownerActive = await activeJob(owner, catalogueId);
    expect(ownerActive.status).toBe(200);
    const ownersRead = await json<PdfImportRead | null>(ownerActive);
    expect(ownersRead?.id).toBe(ownersJob.id);
    // The uploader is on the wire so Review can rebuild a collaborator's
    // staging key from this state alone.
    expect(ownersRead?.uploaderId).toBe(owner.userId);

    const collaboratorActive = await activeJob(collaborator, catalogueId);
    expect(collaboratorActive.status).toBe(200);
    const collaboratorsRead = await json<PdfImportRead | null>(
      collaboratorActive,
    );
    expect(collaboratorsRead?.id).toBe(collaboratorsJob.id);
    expect(collaboratorsRead?.uploaderId).toBe(collaborator.userId);
  });

  it("refuses a second job for the same member and keeps answering the first until it is discarded", async () => {
    const owner = await freshUser("resume-second");
    const catalogueId = await makeCatalogue(owner.userId);
    const first = await createJob(owner, catalogueId);

    const second = await req(
      "POST",
      `/api/v1/catalogues/${catalogueId}/import/pdf`,
      {
        cookies: owner.cookies,
        body: { fileName: "second.pdf", fileSize: 2048, pageCount: 1 },
      },
    );
    expect(second.status).toBe(409);
    expect((await err(second)).code).toBe("conflict");

    const stillFirst = await json<PdfImportRead | null>(
      await activeJob(owner, catalogueId),
    );
    expect(stillFirst?.id).toBe(first.id);

    // Discarding the first frees the slot: the next create is a new job.
    expect((await discard(owner, catalogueId, first.id)).status).toBe(204);
    const replacement = await createJob(owner, catalogueId);
    expect(replacement.id).not.toBe(first.id);
    expect(
      (await json<PdfImportRead | null>(await activeJob(owner, catalogueId)))
        ?.id,
    ).toBe(replacement.id);
  });

  it("answers null when the caller has no job and to a member who is not the uploader", async () => {
    const owner = await freshUser("resume-none-owner");
    const collaborator = await freshUser("resume-none-collab");
    const catalogueId = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId, userId: collaborator.userId });
    await createJob(owner, catalogueId);

    const collabActive = await activeJob(collaborator, catalogueId);
    expect(collabActive.status).toBe(200);
    expect(await json(collabActive)).toBeNull();
  });

  it("refuses active to a non-member", async () => {
    const owner = await freshUser("resume-stranger-owner");
    const stranger = await freshUser("resume-stranger");
    const catalogueId = await makeCatalogue(owner.userId);
    await createJob(owner, catalogueId);

    const refused = await activeJob(stranger, catalogueId);
    expect(refused.status).toBe(403);
    expect((await err(refused)).code).toBe("forbidden");
  });

  it("excludes an expired job but still answers its row on the job read", async () => {
    const owner = await freshUser("resume-expired");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    await db
      .update(pdfImportsTable)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pdfImportsTable.id, created.id));

    expect(await json(await activeJob(owner, catalogueId))).toBeNull();

    // The job read still answers the row: the UI needs the status and the
    // expiry to explain why it cannot resume, instead of a blank 404.
    const row = await req(
      "GET",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}`,
      { cookies: owner.cookies },
    );
    expect(row.status).toBe(200);
    const read = await json<PdfImportRead>(row);
    expect(read.id).toBe(created.id);
    expect(read.status).toBe("uploading");
    expect(read.expiresAt.seconds).toBeLessThan(Math.floor(Date.now() / 1000));
  });

  it("keeps acting as one definition of unfinished for create and active", async () => {
    // A terminal 'failed' row must neither block a create nor answer active;
    // the only way both can hold is the shared query.
    const owner = await freshUser("resume-failed");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    await db
      .update(pdfImportsTable)
      .set({ status: "failed" })
      .where(eq(pdfImportsTable.id, created.id));

    expect(await json(await activeJob(owner, catalogueId))).toBeNull();
    const next = await createJob(owner, catalogueId);
    expect(next.id).not.toBe(created.id);
  });
});

describe("discarding a PDF import", () => {
  it("sweeps the job's prefix, spares sibling staging and keeps the row for quota and expiry", async () => {
    const owner = await freshUser("discard-owner");
    const catalogueId = await makeCatalogue(owner.userId);
    const artworkId = uuid();
    const siblingEntry = `art${uuid().slice(0, 10)}`;
    const siblingBytes = await makeJpeg(300, 300);
    const staged = await stagePhoto(
      owner.cookies,
      catalogueId,
      artworkId,
      siblingEntry,
      new File([siblingBytes], "artwork.jpg", { type: "image/jpeg" }),
    );
    expect(staged.status).toBe(200);

    // A second job that is already terminal must not lose its staging when
    // the first is discarded: the sweep is the job's prefix, not the
    // catalogue's.
    const finished = await createJob(owner, catalogueId);
    const finishedEntry = `done${uuid().slice(0, 10)}`;
    await stageCandidate(owner, catalogueId, finished.id, finishedEntry);
    await setStatus(finished.id, "failed");

    const discarded = await createJob(owner, catalogueId);
    await stageCandidate(
      owner,
      catalogueId,
      discarded.id,
      `gone${uuid().slice(0, 10)}`,
    );
    expect(
      await listObjects(
        stagedJobPrefix(owner.userId, catalogueId, discarded.id),
      ),
    ).toHaveLength(1);
    expect(await quotaRows(owner.userId)).toBe(2);

    const answer = await discard(owner, catalogueId, discarded.id);
    expect(answer.status).toBe(204);

    // The row survives, terminal, with its seven-day clock: discard must not
    // become a free quota reset.
    const row = await rowOf(discarded.id);
    expect(row).toBeDefined();
    expect(row.status).toBe("discarded");
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await quotaRows(owner.userId)).toBe(2);

    expect(
      await listObjects(
        stagedJobPrefix(owner.userId, catalogueId, discarded.id),
      ),
    ).toEqual([]);
    // The sibling job's candidate and the artwork's staged photo are intact.
    expect(
      await listObjects(
        stagedJobPrefix(owner.userId, catalogueId, finished.id),
      ),
    ).toHaveLength(1);
    expect(
      await listObjects(
        stagedArtworkPrefix(owner.userId, catalogueId, artworkId),
      ),
    ).toHaveLength(1);

    // Active no longer answers it, and the discard route is idempotent.
    expect(await json(await activeJob(owner, catalogueId))).toBeNull();
    expect((await discard(owner, catalogueId, discarded.id)).status).toBe(204);
    expect((await rowOf(discarded.id)).status).toBe("discarded");
  });

  it("refuses a member who is not the uploader with not-found and a stranger with forbidden", async () => {
    const owner = await freshUser("discard-isolation-owner");
    const collaborator = await freshUser("discard-isolation-collab");
    const stranger = await freshUser("discard-isolation-stranger");
    const catalogueId = await makeCatalogue(owner.userId);
    await db
      .insert(collaboratorsTable)
      .values({ catalogueId, userId: collaborator.userId });
    const job = await createJob(owner, catalogueId);

    for (const { method, path, body } of [
      {
        method: "GET" as const,
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}`,
      },
      {
        method: "POST" as const,
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}/analyze`,
        body: { transcript: "--- page 1 ---\nStudy" },
      },
      {
        method: "POST" as const,
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}/confirm`,
        body: {
          rows: [{ rowId: "row-0", title: "Study", artistName: "Ana Ruiz" }],
        },
      },
    ]) {
      const refused = await req(method, path, {
        cookies: collaborator.cookies,
        ...(body === undefined ? {} : { body }),
      });
      expect(refused.status).toBe(404);
      expect((await err(refused)).code).toBe("not-found");
    }

    // Ownership is asked before the body is parsed: a malformed body must not
    // turn another member's job into a 400 that confirms the job exists.
    for (const { path, body } of [
      {
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}/analyze`,
        body: {},
      },
      {
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}/presign`,
        body: {},
      },
      {
        path: `/api/v1/catalogues/${catalogueId}/import/pdf/${job.id}/confirm`,
        body: { rows: [] },
      },
    ]) {
      const refused = await req("POST", path, {
        cookies: collaborator.cookies,
        body,
      });
      expect(refused.status).toBe(404);
      expect((await err(refused)).code).toBe("not-found");
    }

    const collabDiscard = await discard(collaborator, catalogueId, job.id);
    expect(collabDiscard.status).toBe(404);
    expect((await err(collabDiscard)).code).toBe("not-found");
    // The collaborator's refusal changed nothing.
    expect((await rowOf(job.id)).status).toBe("uploading");
    expect(
      (await json<PdfImportRead | null>(await activeJob(owner, catalogueId)))
        ?.id,
    ).toBe(job.id);

    const strangerDiscard = await discard(stranger, catalogueId, job.id);
    expect(strangerDiscard.status).toBe(403);
    expect((await err(strangerDiscard)).code).toBe("forbidden");
  });

  it("refuses a job a worker has already imported or is confirming, and allows a failed one", async () => {
    const owner = await freshUser("discard-status");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);

    await setStatus(created.id, "confirming");
    const confirming = await discard(owner, catalogueId, created.id);
    expect(confirming.status).toBe(409);
    expect((await err(confirming)).code).toBe("conflict");
    expect((await rowOf(created.id)).status).toBe("confirming");

    await setStatus(created.id, "imported");
    const imported = await discard(owner, catalogueId, created.id);
    expect(imported.status).toBe(409);
    expect((await err(imported)).code).toBe("conflict");
    expect((await rowOf(created.id)).status).toBe("imported");

    await setStatus(created.id, "failed");
    expect((await discard(owner, catalogueId, created.id)).status).toBe(204);
    expect((await rowOf(created.id)).status).toBe("discarded");
  });

  it("lets the uploader clear an expired job that cannot be analysed or confirmed", async () => {
    const owner = await freshUser("discard-expired");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    await db
      .update(pdfImportsTable)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pdfImportsTable.id, created.id));

    // Uploading: the expiry, not the status, is the refusal.
    const analyze = await req(
      "POST",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}/analyze`,
      { cookies: owner.cookies, body: { transcript: "page 1" } },
    );
    expect(analyze.status).toBe(409);
    expect((await err(analyze)).message).toContain("expired");

    // Ready: the same expiry refusal, after the readiness gate.
    await setStatus(created.id, "ready");
    const confirm = await req(
      "POST",
      `/api/v1/catalogues/${catalogueId}/import/pdf/${created.id}/confirm`,
      {
        cookies: owner.cookies,
        body: {
          rows: [{ rowId: "row-0", title: "Study", artistName: "Ana Ruiz" }],
        },
      },
    );
    expect(confirm.status).toBe(409);
    expect((await err(confirm)).message).toContain("expired");

    expect(await json(await activeJob(owner, catalogueId))).toBeNull();
    expect((await discard(owner, catalogueId, created.id)).status).toBe(204);
    const row = await rowOf(created.id);
    expect(row.status).toBe("discarded");
    // The expiry, not the status, is what retires it: the seven-day clock is
    // untouched by a discard.
    expect(row.expiresAt.getTime()).toBeLessThan(Date.now());
  });

  it("does not resurrect a job discarded while a retry is running", async () => {
    const owner = await freshUser("discard-retry");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    const entryId = `gone${uuid().slice(0, 10)}`;
    await stageCandidate(owner, catalogueId, created.id, entryId);

    await db
      .update(pdfImportsTable)
      .set({
        status: "analyzing",
        chunks: pdfChunkStateSchema.parse({
          fileSize: 1024,
          transcript: "--- page 1 ---\nStudy, Ana Ruiz, 1950",
          chunks: [{ index: 0, fromPage: 1, toPage: 1, status: "failed" }],
        }),
        result: pdfImportResultSchema.parse({
          rows: [],
          skippedFields: [],
          warnings: [],
          failedPageRanges: [{ fromPage: 1, toPage: 1 }],
        }),
      })
      .where(eq(pdfImportsTable.id, created.id));

    // The retry's model call is in flight when the member discards. Every
    // write the worker makes afterwards is conditional on `analyzing`, so the
    // row stays discarded and the swept staging prefix is not recreated.
    await runPdfImportJob(
      { type: "pdf-import", action: "retry", jobId: created.id },
      {
        model: "test/model",
        retryDelayMs: 0,
        complete: async () => {
          expect((await discard(owner, catalogueId, created.id)).status).toBe(
            204,
          );
          return {
            content: JSON.stringify({
              artworks: [
                { title: "Study", artistName: "Ana Ruiz", sourcePages: [1] },
              ],
            }),
          };
        },
      },
    );

    const row = await rowOf(created.id);
    expect(row.status).toBe("discarded");
    expect(
      await listObjects(stagedJobPrefix(owner.userId, catalogueId, created.id)),
    ).toEqual([]);
  });

  it("does not resurrect a job discarded while its analysis is running", async () => {
    const owner = await freshUser("discard-inflight");
    const catalogueId = await makeCatalogue(owner.userId);
    const created = await createJob(owner, catalogueId);
    await db
      .update(pdfImportsTable)
      .set({
        status: "analyzing",
        chunks: pdfChunkStateSchema.parse({
          fileSize: 1024,
          transcript: "--- page 1 ---\nStudy, Ana Ruiz, 1950",
          chunks: [{ index: 0, fromPage: 1, toPage: 1, status: "pending" }],
        }),
      })
      .where(eq(pdfImportsTable.id, created.id));

    // Discard lands while the model call is in flight; the worker's final
    // write must not move the row out of `discarded`.
    await runPdfImportJob(
      { type: "pdf-import", action: "analyze", jobId: created.id },
      {
        model: "test/model",
        retryDelayMs: 0,
        complete: async () => {
          expect((await discard(owner, catalogueId, created.id)).status).toBe(
            204,
          );
          return {
            content: JSON.stringify({
              artworks: [
                { title: "Study", artistName: "Ana Ruiz", sourcePages: [1] },
              ],
            }),
          };
        },
      },
    );

    const row = await rowOf(created.id);
    expect(row.status).toBe("discarded");
    expect(await json(await activeJob(owner, catalogueId))).toBeNull();
  });
});
