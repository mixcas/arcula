// A throwaway client build and web server entry for the static-serving suites.
//
// The real renderer is covered by the web suite (its seam is `render`); these
// suites prove the HTTP host's wiring instead: which addresses reach the
// renderer, what the renderer is given, and how its status, headers and body
// come back. The server entry is a real module imported through the same lazy
// `import()` the deploy uses, so a broken path or a missing manifest fails here
// rather than on the first request.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const FIXTURE_PAGE_HTML =
  '<!doctype html><html lang="en"><head><title>Fixture page</title></head><body>FIXTURE-RENDER</body></html>';

export const FIXTURE_JS = "console.log('fixture');";
export const FIXTURE_CSS = "body{}";
export const FIXTURE_TTF = "fixture-ttf";
export const FIXTURE_MANIFEST = '{"name":"fixture"}';

/** The client entry the manifest claims, as the host derives its URLs. */
export const FIXTURE_SCRIPT = "/assets/entry-client-abc123.js";
export const FIXTURE_STYLE = "/assets/entry-client-abc123.css";

export interface FixtureRenderInput {
  url: string;
  cookies: string;
  session: {
    id: string;
    email: string | null;
    emailVerified: boolean;
    name: string | null;
  } | null;
  origin: string;
  assets: { scripts: string[]; styles: string[] };
  transport: (path: string, init?: RequestInit) => Promise<Response>;
}

export interface FixtureRenderResult {
  html: string | null;
  status: number;
  headers: Record<string, string | string[]>;
}

export type FixtureRenderer = (
  input: FixtureRenderInput,
) => FixtureRenderResult | Promise<FixtureRenderResult>;

interface FixtureState {
  calls: FixtureRenderInput[];
  render: FixtureRenderer;
}

const GLOBAL = "__arculaSpaFixture";

const fixtureGlobal = () =>
  globalThis as typeof globalThis & { [GLOBAL]?: FixtureState };

/**
 * The fixture entry. It writes a marker when the module loads, which is how a
 * suite proves the entry is imported lazily: `/api/health` must leave the
 * marker absent.
 */
const ENTRY_SERVER = `
import { writeFileSync } from "node:fs";

writeFileSync(new URL("./loaded.txt", import.meta.url), "loaded");

export async function render(input) {
  const fixture = globalThis.__arculaSpaFixture;
  if (!fixture) throw new Error("no fixture renderer installed");
  fixture.calls.push(input);
  return fixture.render(input);
}
`;

const DEFAULT_RENDERER: FixtureRenderer = () => ({
  html: FIXTURE_PAGE_HTML,
  status: 200,
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-cache",
  },
});

export interface SpaFixture {
  root: string;
  distDir: string;
  serverDir: string;
  /** Install the renderer the fixture entry calls for the next requests. */
  setRenderer(renderer: FixtureRenderer): void;
  /** The inputs the entry has received, in request order. */
  calls(): FixtureRenderInput[];
  /** A second staged page whose server entry has never been imported. */
  freshServer(): Promise<{ distDir: string; serverDir: string }>;
  cleanup(): Promise<void>;
}

/**
 * Write the two staged artifacts a deploy carries: the client build with its
 * manifest under `dist/`, and the server entry beside it under `server/`.
 */
export async function createSpaFixture(): Promise<SpaFixture> {
  const root = await mkdtemp(join(tmpdir(), "arcula-spa-"));
  const distDir = join(root, "dist");
  const serverDir = join(root, "server");

  await mkdir(join(distDir, "assets"), { recursive: true });
  await mkdir(join(distDir, "fonts"), { recursive: true });
  await mkdir(join(distDir, ".vite"), { recursive: true });
  await writeFile(
    join(distDir, "fonts/DarkerGrotesque-Regular.ttf"),
    FIXTURE_TTF,
  );
  await writeFile(join(distDir, "assets/entry-client-abc123.js"), FIXTURE_JS);
  await writeFile(join(distDir, "assets/entry-client-abc123.css"), FIXTURE_CSS);
  await writeFile(join(distDir, "assets/blob.bin"), "bin");
  await writeFile(join(distDir, "manifest.json"), FIXTURE_MANIFEST);
  await writeFile(
    join(distDir, ".vite/manifest.json"),
    JSON.stringify({
      "entry-client": {
        file: "assets/entry-client-abc123.js",
        css: ["assets/entry-client-abc123.css"],
        isEntry: true,
      },
    }),
  );

  let servers = 0;
  const writeServer = async (dir: string): Promise<string> => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(join(dir, "entry-server.js"), ENTRY_SERVER);
    return dir;
  };
  await writeServer(serverDir);

  fixtureGlobal()[GLOBAL] = {
    calls: [],
    render: DEFAULT_RENDERER,
  };

  process.env.WEB_DIST = distDir;

  return {
    root,
    distDir,
    serverDir,
    setRenderer(renderer) {
      const state = fixtureGlobal()[GLOBAL];
      if (!state) throw new Error("the fixture was not installed");
      state.calls = [];
      state.render = renderer;
    },
    calls() {
      return fixtureGlobal()[GLOBAL]?.calls ?? [];
    },
    async freshServer() {
      servers += 1;
      const pageRoot = join(root, `page-${servers}`);
      const freshDist = join(pageRoot, "dist");
      const freshServer = join(pageRoot, "server");
      await mkdir(join(freshDist, ".vite"), { recursive: true });
      await mkdir(join(freshDist, "assets"), { recursive: true });
      await writeFile(
        join(freshDist, ".vite/manifest.json"),
        JSON.stringify({
          "entry-client": {
            file: "assets/entry-client-abc123.js",
            css: ["assets/entry-client-abc123.css"],
            isEntry: true,
          },
        }),
      );
      await writeServer(freshServer);
      return { distDir: freshDist, serverDir: freshServer };
    },
    async cleanup() {
      delete process.env.WEB_DIST;
      delete fixtureGlobal()[GLOBAL];
      await rm(root, { recursive: true, force: true });
    },
  };
}
