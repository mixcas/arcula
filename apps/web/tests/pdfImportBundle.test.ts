import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The bundle rule, asserted at the source graph.
 *
 * `bun run test:web` does not build, and there is no manifest to read, so the
 * honest cheap guard is the static import graph: start at the route table,
 * follow every static edge, and prove no reachable module names `pdfjs-dist`.
 * The PDF import page is reachable only through `React.lazy(() => import(...))`,
 * which is a dynamic edge and therefore not a main-bundle edge.
 *
 * This is deliberately a source test, not a parser test: the same call would
 * stay green if the router stopped lazy-loading the page, and that is the
 * regression it exists to catch.
 */

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = path.join(WEB_ROOT, "src");
const ROUTES = path.join(SRC, "routes.tsx");
// The route table's lazily-imported components live beside it; the route
// table imports them, so the route table's eager graph still reaches this module.
const ROUTE_PAGES = path.join(SRC, "routePages.tsx");
const PDF_PAGE = path.join(
  SRC,
  "components/manage/import/pdf/PdfImportPage.tsx",
);
const PDF_WORKER = path.join(
  SRC,
  "components/manage/import/pdf/pdfExtract.worker.ts",
);
const PDF_CLIENT = path.join(
  SRC,
  "components/manage/import/pdf/pdfExtractClient.ts",
);
const VITE_CONFIG = path.join(WEB_ROOT, "vite.config.ts");

/** Every static import/export-from specifier, in source order. */
const staticSpecifiers = (source: string): string[] => {
  const specifiers: string[] = [];
  for (const match of source.matchAll(/\bimport\s+["']([^"']+)["']/g)) {
    if (match[1]) specifiers.push(match[1]);
  }
  for (const match of source.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
};

const resolveImport = (fromFile: string, specifier: string): string | null => {
  const clean = specifier.split("?")[0] ?? specifier;
  let base: string;
  if (clean.startsWith("@/")) {
    base = path.join(SRC, clean.slice(2));
  } else if (clean.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), clean);
  } else {
    return null;
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  return (
    candidates.find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    ) ?? null
  );
};

/** Every file the eager graph reaches from the route table. */
const eagerGraph = (): Map<string, string> => {
  const seen = new Map<string, string>();
  const queue = [ROUTES];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    const source = readFileSync(file, "utf8");
    seen.set(file, source);
    for (const specifier of staticSpecifiers(source)) {
      const resolved = resolveImport(file, specifier);
      if (resolved !== null) queue.push(resolved);
    }
  }
  return seen;
};

describe("the PDF importer's bundle shape", () => {
  it("lazy-loads the import page and never statically imports it", () => {
    const pages = readFileSync(ROUTE_PAGES, "utf8");

    expect(pages).toMatch(
      /React\.lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/components\/manage\/import\/pdf\/PdfImportPage["']\s*\)\s*,?\s*\)/,
    );
    expect(pages).not.toMatch(/from\s+["'][^"']*PdfImportPage["']/);
    expect(pages).not.toMatch(/\bimport\s+["'][^"']*PdfImportPage["']/);
  });

  it("has no eager edge from the route table to pdfjs-dist", () => {
    const graph = eagerGraph();

    expect(graph.has(PDF_PAGE)).toBe(false);
    for (const [file, source] of graph) {
      expect(source, `${file} reaches pdfjs-dist eagerly`).not.toContain(
        "pdfjs-dist",
      );
    }
  });

  it("imports the parser dynamically inside the worker only", () => {
    const worker = readFileSync(PDF_WORKER, "utf8");
    const client = readFileSync(PDF_CLIENT, "utf8");

    expect(worker).toContain('await import("pdfjs-dist")');
    expect(worker).not.toMatch(/from\s+["']pdfjs-dist["']/);
    // pdf.js v6 has no `disableWorker`; the message handler runs on this
    // worker's own event loop rather than a nested worker with a workerSrc.
    expect(worker).toMatch(/pdfjs-dist\/build\/pdf\.worker\.mjs/);
    expect(worker).toContain("pdfjsWorker");
    expect(worker).not.toContain("GlobalWorkerOptions.workerSrc");
    // The page-side client creates the worker and never loads the parser.
    expect(client).toContain("new Worker(");
    expect(client).toContain(
      'new URL("./pdfExtract.worker.ts", import.meta.url)',
    );
    expect(client).not.toMatch(/(?:from|import)\s*\(?\s*["']pdfjs-dist["']/);
  });

  it("keeps the worker as an ES module so the parser chunk is shared", () => {
    const config = readFileSync(VITE_CONFIG, "utf8");

    expect(config).toMatch(/worker:\s*\{[\s\S]{0,240}?format:\s*["']es["']/);
    expect(config).not.toContain("manualChunks");
  });
});
