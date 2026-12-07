import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

import {
  createHttpTransport,
  createSsrMiddleware,
  devClientAssets,
  resolveDevSession,
} from "./src/server/devHost";
import type { RenderPageInput, RenderResult } from "./src/entry-server";

// One .env at the repo root; the api reads it too, and Vite would otherwise
// look only at its own root.
const envDir = path.resolve(import.meta.dirname, "..", "..");

/**
 * Vite in its custom-app mode, rendering document requests through the same
 * server entry the Lambda host will call.
 *
 * The middleware is registered after Vite's own layers, so `/api`, hashed
 * assets, `/@vite/client`, HMR and public files keep their answers. The
 * rendered document goes through `transformIndexHtml`, which adds the dev
 * client and React Refresh preamble; `Html` itself renders the entry script.
 */
const ssrDev = (origin: string, apiTarget: string): Plugin => ({
  name: "arcula:ssr-dev",
  apply: "serve",
  configureServer(server) {
    return () => {
      server.middlewares.use(
        createSsrMiddleware({
          async renderDocument({ url, cookies }) {
            const session = await resolveDevSession(apiTarget, cookies);
            const { render } = (await server.ssrLoadModule(
              "/src/entry-server.tsx",
            )) as { render: (input: RenderPageInput) => Promise<unknown> };
            const result = (await render({
              url,
              cookies,
              session: session.user,
              origin,
              assets: devClientAssets,
              transport: createHttpTransport(apiTarget, cookies),
            })) as RenderResult;
            // The dev client and React Refresh preamble are rendered by
            // `Html` itself: injecting them with `transformIndexHtml` adds
            // head nodes the client render does not have, which breaks
            // full-document hydration.
            const headers = { ...result.headers };
            if (session.setCookie.length > 0) {
              const existing = headers["Set-Cookie"];
              headers["Set-Cookie"] = [
                ...(Array.isArray(existing)
                  ? existing
                  : existing
                    ? [existing]
                    : []),
                ...session.setCookie,
              ];
            }
            return { ...result, headers };
          },
        }),
      );
    };
  },
});

/**
 * The SSR build's boundary around the client-only PDF routes.
 *
 * `routePages.tsx` keeps the viewer pages behind `React.lazy`, so the browser
 * loads them as separate chunks. The server never mounts them, but the
 * bundler would follow the lazy import and pull `@react-pdf/renderer` and
 * `pdfjs-dist` into the server graph. Resolving these page modules to a stub
 * keeps those packages out of the Lambda artifact entirely.
 */
const stubPdfPages = (): Plugin => {
  const stub = path.resolve(import.meta.dirname, "src/server/pdfStub.tsx");
  const pageImport =
    /^\.\/(?:components\/pdf\/(?:CataloguePdfPage|SelectionPdfPage|builder\/(?:Catalogue|Selection)PdfBuilderPage)|components\/manage\/import\/pdf\/PdfImportPage)$/;

  return {
    name: "arcula:ssr-pdf-stub",
    enforce: "pre",
    resolveId(source) {
      return pageImport.test(source) ? stub : undefined;
    },
  };
};

export default defineConfig(({ mode, isSsrBuild }) => {
  // The dev server's /api proxy target. The web client calls relative
  // /api/... paths; in dev the page origin is :3000 and the api lives on
  // :8000, so Vite forwards /api to the target. In prod the SPA is served by
  // the same task as the api, so /api is same-origin and no proxy is needed —
  // the built bundle carries no env var.
  const env = loadEnv(mode, envDir, "");
  const apiTarget = env.VITE_API_TARGET ?? "http://localhost:8000";
  // The configured canonical origin. `loadEnv`'s third argument is what makes
  // the non-`VITE_` name visible here.
  const origin = env.CLIENT_ORIGIN ?? "http://localhost:3000";

  // Source maps are the local and dev default; production is the one
  // exception, and `scripts/build-lambda.sh` sets this to `off` for a
  // production package and to `on` for dev. It is deliberately NOT
  // VITE_-prefixed: Vite inlines a VITE_ value into the client bundle, and
  // this is a build instruction, not client configuration. `true` is Vite's
  // linked form — a separate .map beside the bundle with a sourceMappingURL
  // comment naming it — never `hidden` (no reference, so no DevTools step)
  // and never `inline` (one unreadable bundle).
  const emitSourceMaps = process.env.ARCULA_SOURCE_MAPS !== "off";

  return {
    appType: "custom",
    plugins: [
      react(),
      ...(isSsrBuild ? [stubPdfPages()] : [ssrDev(origin, apiTarget)]),
    ],

    envDir,

    // The client build owns the public files. The server artifact is code
    // only: copying the public tree into it would ship a second public copy
    // and a `manifest.json` that is not the build manifest.
    publicDir: isSsrBuild ? false : "public",

    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
      },
    },

    server: {
      port: 3000,
      host: true,
      proxy: {
        "/api": { target: apiTarget, changeOrigin: true },
      },
    },

    // The server artifact runs on the Lambda, whose package installs only its
    // native and wasm dependencies (sharp, harfbuzzjs). Every JavaScript
    // dependency must therefore be in the bundle: React, React DOM, React
    // Router, Mantine, the app and the browser libraries it imports. Node
    // built-ins stay external, which is what `target: node` expects.
    ssr: isSsrBuild ? { noExternal: true } : undefined,

    build: isSsrBuild
      ? {
          outDir: "dist-server",
          emptyOutDir: true,
          // The server artifact has no HTML and no manifest: the client build
          // owns both. Its entry name is the path the Lambda imports.
          manifest: false,
          sourcemap: emitSourceMaps,
          rolldownOptions: {
            output: { entryFileNames: "entry-server.js" },
          },
        }
      : {
          outDir: "dist",
          manifest: true,
          sourcemap: emitSourceMaps,
          // No index.html: the client entry is the build's one input.
          rolldownOptions: {
            input: {
              "entry-client": path.resolve(
                import.meta.dirname,
                "src/entry-client.tsx",
              ),
            },
          },
          // ES, not IIFE: the PDF import's module worker shares pdf.js's parser
          // chunk instead of inlining both decoders into every worker bundle.
          // The research measured ~799 kB gzip for the IIFE form against a
          // ~6 kB entry beside a shared ~503 kB gzip parser.
          // The worker's own output follows the SPA's map setting: the dev
          // artifact must carry maps for every authored script, and the gate in
          // scripts/build-lambda.sh reads that literally.
          worker: {
            format: "es",
            rolldownOptions: { output: { sourcemap: emitSourceMaps } },
          },
        },
  };
});
