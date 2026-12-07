import { PRODUCT_NAME } from "@arcula/shared";

/**
 * The one page React does not render.
 *
 * When the renderer itself throws there is no tree to fall back to, so the host
 * answers this small, self-contained document instead: the brand, one plain
 * sentence and a way home. It has no stylesheet, font or script dependency, so
 * a failure in any of those cannot also break the error answer.
 *
 * The API host keeps a second copy (`apps/api/src/spa.ts`) for the other
 * failure point: the server entry failing to import, before React is reached.
 * The packages cannot share a module, so the copies are deliberate; both render
 * the brand title, "This page could not be rendered." and `private, no-cache`
 * (the page contract), and must be changed together.
 */
export const renderErrorPage = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${PRODUCT_NAME}</title>
    <style>
      :root { color-scheme: light; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 2rem;
        background: #f6f3ee;
        color: #1d1b18;
        font-family: "Helvetica Neue", Arial, sans-serif;
        line-height: 1.5;
      }
      main { max-width: 34rem; }
      h1 {
        margin: 0 0 0.75rem;
        font-size: 1.5rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      p { margin: 0 0 1rem; }
      a { color: inherit; }
    </style>
  </head>
  <body>
    <main>
      <h1>${PRODUCT_NAME}</h1>
      <p>This page could not be rendered.</p>
      <p>The problem is on our side, not yours. Try again in a moment.</p>
      <p><a href="/">Go to the home page</a></p>
    </main>
  </body>
</html>
`;

/** The response headers every error answer carries. */
export const errorPageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-cache",
} as const;
