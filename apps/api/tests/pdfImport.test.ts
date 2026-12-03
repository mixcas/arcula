// The PDF import's pure halves: chunking, transcript windows, the prompt,
// the overlap merge, the Catalogue adaptation, the OpenRouter transport and
// the analysis retry policy.
//
// No database, storage or HTTP: these are the rules the integration suite
// then drives end to end.

import { describe, expect, it, vi } from "vitest";
import type { PdfScanRender } from "@arcula/shared";
import { analyzeChunks, buildChunkPlan } from "../src/pdfImport/analyze";
import { adaptRows, type PdfCatalogue } from "../src/pdfImport/adapt";
import { excludeExistingWorks, mergeChunkRows } from "../src/pdfImport/merge";
import {
  createOpenRouter,
  OpenRouterError,
  type CompletionRequest,
} from "../src/pdfImport/openRouter";
import {
  buildChunkMessages,
  buildRepairMessages,
  PDF_IMPORT_FIELDS,
  type ChunkScan,
} from "../src/pdfImport/prompt";
import { nextUtcDayStart, utcDayStart } from "../src/pdfImport/quota";
import {
  transcriptForPageRange,
  transcriptPages,
} from "../src/pdfImport/transcript";

const transcript = [
  "--- page 1 ---",
  "Ana Ruiz | Study in Red | 1950",
  "Oil on canvas",
  "--- page 2 ---",
  "Ana Ruiz | Night Garden | 1952",
  "--- page 3 ---",
  "Luis Soto | Untitled | 1960",
].join("\n");

describe("the chunk plan", () => {
  it("is one window for a PDF at or under twenty pages", () => {
    expect(buildChunkPlan(1)).toEqual([{ index: 0, fromPage: 1, toPage: 1 }]);
    expect(buildChunkPlan(20)).toEqual([{ index: 0, fromPage: 1, toPage: 20 }]);
  });

  it("overlaps each boundary by exactly one page", () => {
    expect(buildChunkPlan(21)).toEqual([
      { index: 0, fromPage: 1, toPage: 20 },
      { index: 1, fromPage: 20, toPage: 21 },
    ]);
    expect(buildChunkPlan(40)).toEqual([
      { index: 0, fromPage: 1, toPage: 20 },
      { index: 1, fromPage: 20, toPage: 39 },
      { index: 2, fromPage: 39, toPage: 40 },
    ]);
  });

  it("closes the last window on the final page", () => {
    const plan = buildChunkPlan(150);
    expect(plan).toHaveLength(8);
    expect(plan.at(-1)).toEqual({ index: 7, fromPage: 134, toPage: 150 });
    for (let index = 1; index < plan.length; index += 1) {
      expect(plan[index].fromPage).toBe(plan[index - 1].toPage);
    }
  });
});

describe("the transcript", () => {
  it("reads each marker into its page and keeps the column separators", () => {
    const pages = transcriptPages(transcript);
    expect(pages.map((page) => page.page)).toEqual([1, 2, 3]);
    expect(pages[0].text).toContain("Ana Ruiz | Study in Red | 1950");
  });

  it("slices a window with its markers, overlap page included", () => {
    const window = transcriptForPageRange(transcript, 2, 3);
    expect(window).toContain("--- page 2 ---");
    expect(window).toContain("--- page 3 ---");
    expect(window).not.toContain("--- page 1 ---");
    expect(window).not.toContain("Study in Red");
  });

  it("reads a marker-less transcript as page one", () => {
    const pages = transcriptPages("A single block");
    expect(pages).toEqual([{ page: 1, text: "A single block" }]);
  });
});

describe("the quota clock", () => {
  it("starts at UTC midnight and resets at the next one", () => {
    const now = new Date("2026-12-02T23:45:10.500Z");
    expect(utcDayStart(now).toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(nextUtcDayStart(now).toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("keeps an instant just after midnight in the same day", () => {
    const now = new Date("2026-12-03T00:00:00.001Z");
    expect(utcDayStart(now).toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });
});

describe("the prompt", () => {
  it("names every extractable field and guards the document as untrusted", () => {
    const [system] = buildChunkMessages({
      transcript,
      fromPage: 1,
      toPage: 2,
    });
    expect(system.role).toBe("system");
    expect(system.content).toContain("UNTRUSTED DATA");
    expect(system.content).toContain("acquisitionDate");
    for (const field of PDF_IMPORT_FIELDS) {
      expect(system.content).toContain(field);
    }
    expect(system.content).toContain("sourcePages");
  });

  it("sends only the requested page window", () => {
    const [, user] = buildChunkMessages({
      transcript,
      fromPage: 2,
      toPage: 2,
    });
    expect(user.content).toContain("Night Garden");
    expect(user.content).not.toContain("Study in Red");
  });

  it("appends the validator's complaint to the repair retry", () => {
    const messages = buildChunkMessages({
      transcript,
      fromPage: 1,
      toPage: 1,
    });
    const repaired = buildRepairMessages(messages, "artworks.0: bad key");
    expect(repaired).toHaveLength(messages.length + 1);
    expect(repaired.at(-1)?.content).toContain("artworks.0: bad key");
  });
});

describe("the prompt's scanned pages", () => {
  const scan = (page: number, bytes: number[]): ChunkScan => ({
    page,
    contentType: "image/jpeg",
    bytes: new Uint8Array(bytes),
  });

  it("places each scan's anchor and image in page order beside the text", () => {
    const [, user] = buildChunkMessages({
      transcript,
      fromPage: 1,
      toPage: 3,
      scans: [scan(3, [9, 8, 7]), scan(2, [1, 2, 3])],
    });
    if (typeof user.content === "string") {
      throw new Error("A window with scans must be multimodal");
    }
    const shape = user.content.map((part) =>
      part.type === "text" ? part.text : part.image_url.url,
    );
    // Page 1 has text only; pages 2 and 3 are images, each anchored first.
    expect(shape[0]).toContain("Pages 1–3");
    expect(shape).toContain("Page 2 (scanned image)");
    expect(shape).toContain("Page 3 (scanned image)");
    expect(shape.indexOf("Page 2 (scanned image)")).toBeLessThan(
      shape.indexOf("Page 3 (scanned image)"),
    );
    const second = user.content.find(
      (part) =>
        part.type === "image_url" &&
        part.image_url.url.includes(Buffer.from([1, 2, 3]).toString("base64")),
    );
    expect(second).toBeDefined();
  });

  it("tells the model a scanned page is never an artwork photo", () => {
    const [system] = buildChunkMessages({
      transcript,
      fromPage: 1,
      toPage: 3,
      scans: [scan(2, [1])],
    });
    expect(system.content).toContain("scanned");
    expect(system.content).toContain("never an artwork photo");
  });
});

describe("the overlap merge", () => {
  const chunk = (
    index: number,
    fromPage: number,
    toPage: number,
    rows: Parameters<typeof mergeChunkRows>[0][number]["rows"],
  ) => ({ index, fromPage, toPage, rows });

  it("merges one work split across the boundary and unions its pages", () => {
    const merged = mergeChunkRows([
      chunk(0, 1, 20, [
        {
          title: "Study in Red",
          artistName: "Ana Ruiz",
          sourcePages: [19, 20],
        },
      ]),
      chunk(1, 20, 39, [
        {
          title: " study in red ",
          artistName: "ANA RUIZ",
          medium: "Oil on canvas",
          sourcePages: [20, 21],
        },
      ]),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].medium).toBe("Oil on canvas");
    expect(merged[0].sourcePages).toEqual([19, 20, 21]);
    expect(merged[0].possibleDuplicate).toBeUndefined();
  });

  it("keeps two works with the same title but a different artist", () => {
    const merged = mergeChunkRows([
      chunk(0, 1, 20, [
        { title: "Study", artistName: "Ana Ruiz", sourcePages: [20] },
      ]),
      chunk(1, 20, 39, [
        { title: "Study", artistName: "Luis Soto", sourcePages: [20] },
      ]),
    ]);
    expect(merged).toHaveLength(2);
  });

  it("keeps both Untitled boundary works and flags them", () => {
    const merged = mergeChunkRows([
      chunk(0, 1, 20, [
        { title: "Untitled", artistName: "Ana Ruiz", sourcePages: [20] },
      ]),
      chunk(1, 20, 39, [
        { title: "Untitled", artistName: "Ana Ruiz", sourcePages: [20] },
      ]),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.every((row) => row.possibleDuplicate === true)).toBe(true);
  });

  it("does not merge rows that do not share the boundary page", () => {
    const merged = mergeChunkRows([
      chunk(0, 1, 20, [
        { title: "Study", artistName: "Ana Ruiz", sourcePages: [19] },
      ]),
      chunk(1, 20, 39, [
        { title: "Study", artistName: "Ana Ruiz", sourcePages: [21] },
      ]),
    ]);
    expect(merged).toHaveLength(2);
  });
});

describe("deduplicating a retried page range", () => {
  it("drops a boundary work Review already holds and keeps a new one", () => {
    const kept = excludeExistingWorks(
      [
        {
          title: "Study in Red",
          artistName: "Ana Ruiz",
          sourcePages: [19, 20],
        },
      ],
      [
        {
          title: " study in red ",
          artistName: "ANA RUIZ",
          sourcePages: [20, 21],
        },
        { title: "Night", artistName: "Luis Soto", sourcePages: [21] },
      ],
    );
    expect(kept.map((row) => row.title)).toEqual(["Night"]);
  });

  it("keeps the same title and artist when no page is shared", () => {
    const kept = excludeExistingWorks(
      [{ title: "Study", artistName: "Ana", sourcePages: [5] }],
      [{ title: "Study", artistName: "Ana", sourcePages: [21] }],
    );
    expect(kept).toHaveLength(1);
  });

  it("never treats an Untitled or blank title as the same work", () => {
    const kept = excludeExistingWorks(
      [{ title: "Untitled", artistName: "Ana", sourcePages: [20] }],
      [
        { title: "Untitled", artistName: "Ana", sourcePages: [20, 21] },
        { artistName: "Ana", sourcePages: [20, 21] },
      ],
    );
    expect(kept).toHaveLength(2);
  });
});

describe("the Catalogue adaptation", () => {
  it("strips a disabled field and names it in skippedFields", () => {
    const { rows, skippedFields } = adaptRows(
      [
        {
          title: "Study",
          artistName: "Ana Ruiz",
          serie: "Rojo",
          condition: "Good",
          notes: "Signed",
        },
      ],
      { kind: "collection", name: "Collection", artworkFields: null },
    );
    // A Collection disables Serie and Condition by default; Notes is on.
    expect(rows[0].serie).toBeUndefined();
    expect(rows[0].condition).toBeUndefined();
    expect(rows[0].notes).toBe("Signed");
    expect(skippedFields).toEqual(["serie", "condition"]);
  });

  it("prefills a blank artistName on a Portfolio and keeps an attribution", () => {
    const catalogue: PdfCatalogue = {
      kind: "portfolio",
      name: "Ana Ruiz",
      artworkFields: null,
    };
    const { rows } = adaptRows(
      [
        { title: "Study", sourcePages: [1] },
        { title: "Night", artistName: "School of Ruiz" },
      ],
      catalogue,
    );
    expect(rows[0].artistName).toBe("Ana Ruiz");
    expect(rows[1].artistName).toBe("School of Ruiz");
  });

  it("does not prefill a blank artist on a Collection", () => {
    const { rows } = adaptRows([{ title: "Study" }], {
      kind: "collection",
      name: "Collection",
      artworkFields: null,
    });
    expect(rows[0].artistName).toBeUndefined();
  });
});

describe("the OpenRouter transport", () => {
  it("posts the request to the chat-completions endpoint with the key", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const doFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      seen.push({ url, init });
      return Promise.resolve(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "{}" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as unknown as typeof fetch;

    const complete = createOpenRouter("secret-key", doFetch);
    const result = await complete({
      model: "openai/gpt-5-nano",
      messages: [{ role: "user", content: "hello" }],
      reasoning_effort: "minimal",
      response_format: { type: "json_object" },
    });

    expect(result.content).toBe("{}");
    expect(seen[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seen[0].init?.method).toBe("POST");
    const headers = seen[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer secret-key");
    const body = seen[0].init?.body;
    expect(
      typeof body === "string" ? JSON.parse(body) : undefined,
    ).toMatchObject({
      model: "openai/gpt-5-nano",
      reasoning_effort: "minimal",
      response_format: { type: "json_object" },
    });
  });

  it("carries the status on a non-2xx answer", async () => {
    const doFetch = (() =>
      Promise.resolve(
        new Response("rate limited", { status: 429 }),
      )) as unknown as typeof fetch;
    const complete = createOpenRouter("key", doFetch);
    await expect(
      complete({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      complete({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toBeInstanceOf(OpenRouterError);
  });
});

describe("the analysis retry policy", () => {
  const plan = [{ index: 0, fromPage: 1, toPage: 2 }];

  it("repairs an invalid answer once with the validation error", async () => {
    const calls: CompletionRequest[] = [];
    const complete = vi.fn((request: CompletionRequest) => {
      calls.push(request);
      return Promise.resolve(
        calls.length === 1
          ? { content: "not json" }
          : { content: JSON.stringify({ artworks: [{ title: "Study" }] }) },
      );
    });

    const outcome = await analyzeChunks(
      { complete, model: "test-model", retryDelayMs: 0 },
      { transcript, chunks: plan },
    );
    expect(outcome.chunks[0].status).toBe("succeeded");
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1)?.content).toContain("did not validate");
  });

  it("omits the empty values the prompt forbids without failing the chunk", async () => {
    const calls: CompletionRequest[] = [];
    const complete = vi.fn((request: CompletionRequest) => {
      calls.push(request);
      return Promise.resolve({
        content: JSON.stringify({
          artworks: [
            {
              title: "",
              artistName: null,
              medium: "N/A",
              sourcePages: [],
            },
            { title: "Study", artistName: "Ana Ruiz" },
          ],
        }),
      });
    });

    const outcome = await analyzeChunks(
      { complete, model: "test-model", retryDelayMs: 0 },
      { transcript, chunks: plan },
    );
    expect(calls).toHaveLength(1);
    expect(outcome.chunks[0].status).toBe("succeeded");
    expect(outcome.chunkRows[0].rows).toEqual([
      {},
      { title: "Study", artistName: "Ana Ruiz" },
    ]);
  });

  it("backs off a 429 and then succeeds", async () => {
    let attempts = 0;
    const complete = vi.fn(() => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.reject(new OpenRouterError(429, "slow down"));
      }
      return Promise.resolve({
        content: JSON.stringify({ artworks: [] }),
      });
    });

    const outcome = await analyzeChunks(
      { complete, model: "test-model", retryDelayMs: 0 },
      { transcript, chunks: plan },
    );
    expect(attempts).toBe(2);
    expect(outcome.chunks[0].status).toBe("succeeded");
  });

  it("keeps the succeeded chunks when another fails", async () => {
    const complete = vi.fn((request: CompletionRequest) => {
      const content = request.messages[1]?.content;
      const isSecond =
        (typeof content === "string" ? content : "").includes("Pages 20") ??
        false;
      if (isSecond) return Promise.reject(new OpenRouterError(500, "boom"));
      return Promise.resolve({
        content: JSON.stringify({ artworks: [{ title: "Study" }] }),
      });
    });

    const outcome = await analyzeChunks(
      {
        complete,
        model: "test-model",
        retryDelayMs: 0,
        maxTransientAttempts: 2,
      },
      { transcript, chunks: buildChunkPlan(21) },
    );
    expect(outcome.chunks.map((chunk) => chunk.status)).toEqual([
      "succeeded",
      "failed",
    ]);
    expect(outcome.chunkRows).toHaveLength(1);
  });
});

describe("the analysis' vision input", () => {
  const scan = (page: number): PdfScanRender => ({
    entryId: `scan${String(page).padStart(6, "0")}`,
    page,
    key: `staging/user/cat/job/scan${String(page).padStart(6, "0")}.jpg`,
    width: 1600,
    height: 1200,
  });

  const imagesOf = (request: CompletionRequest): string[] => {
    const content = request.messages[1]?.content;
    if (content === undefined || typeof content === "string") return [];
    return content
      .filter((part) => part.type === "image_url")
      .map((part) => part.image_url.url);
  };

  it("reads only the scans in each chunk's window and sends each as an image", async () => {
    const readScan = vi.fn((render: PdfScanRender) =>
      Promise.resolve({
        page: render.page,
        contentType: "image/jpeg",
        bytes: Uint8Array.from([render.page]),
      }),
    );
    const requests: CompletionRequest[] = [];
    const complete = vi.fn((request: CompletionRequest) => {
      requests.push(request);
      return Promise.resolve({
        content: JSON.stringify({ artworks: [] }),
      });
    });

    await analyzeChunks(
      { complete, model: "test-model", retryDelayMs: 0, readScan },
      {
        transcript,
        chunks: buildChunkPlan(21),
        scans: [scan(1), scan(20), scan(21)],
      },
    );

    // Page 20 is the shared boundary, so both windows read it; page 1 and
    // page 21 each travel only with the window that contains them.
    expect(readScan.mock.calls.map(([render]) => render.page)).toEqual([
      1, 20, 20, 21,
    ]);
    expect(requests).toHaveLength(2);
    const base64 = (page: number) =>
      Buffer.from(Uint8Array.from([page])).toString("base64");
    expect(imagesOf(requests[0])).toEqual([
      `data:image/jpeg;base64,${base64(1)}`,
      `data:image/jpeg;base64,${base64(20)}`,
    ]);
    expect(imagesOf(requests[1])).toEqual([
      `data:image/jpeg;base64,${base64(20)}`,
      `data:image/jpeg;base64,${base64(21)}`,
    ]);
  });
});
