# The page is rendered on the server

**Status**: accepted

The page head is specified as a route table — a title for every page, and a
description and four Open Graph tags on the landing page and the public views —
but a static single-page app can only write those tags after JavaScript runs. A
link pasted into a chat previews as the generic product card, a crawler sees an
empty root element, and the first paint is a shell. The head is not the only
casualty: the public Catalogue, Artwork and Selection pages are the product's
link surface, and their content is exactly what a recipient or a crawler should
see before the bundle loads. The contract is
[the page-metadata spec](../specs/page-metadata.md); the implementation ticket is
[#456](https://github.com/mixcas/arcula/issues/456).

## Decision

**Every page is rendered by React on the server as a complete HTML document.**
The root renders `<html>`, `<head>` and `<body>`, and the browser hydrates the
document rather than a mount element. A single `Html` component owns the static
head the old `index.html` carried — charset, viewport, icons, manifest, fonts,
theme color, Mantine's color-scheme script and the bootstrapped origin and
session — and `index.html` is deleted. A render failure answers a small
hardcoded error page carrying the brand title; that is the only page React does
not render.

**The public content routes load their document before rendering.** The app
moves to React Router's data mode: a browser router on the client, a static
handler and static router on the server, and public loaders that return the
existing state unions. The loaders call an injected transport, so the Lambda
reuses the Hono app in-process with the request's cookies and the access module
and Access grants remain the only access implementation; development calls the
API over HTTP. The same entry is rendered by the Vite dev middleware, so local
and production behaviour cannot drift.

**The head is the page's, not a layout default.** Every page renders one
`PageHead` with exactly one `<title>`, and the route table stays in the spec.
When the subject has not loaded, or the read is private, missing or failed, the
head renders `Árcula` explicitly; there is no static shell title to fall back
to, and a titleless page shows its URL. `og:url` uses the configured
`CLIENT_ORIGIN`, serialised into the page and read identically on both sides,
never `window.location`. Ready pages answer `200`. A private or locked Catalogue
answers `403`, and so does a locked Selection; a private or hidden Selection
answers `404`, because the API deliberately folds it into the same not-found as
a deleted one — the page reflects the API's verdict and never invents a `403`.
Not-found answers `404`, a failed public read `500`; every page is `private,
no-cache`.

**The session is seeded, not hydrated.** The host resolves it with Better
Auth's server read, copies any refreshed cookie onto the response, and passes
the core user — never the session token — into the render, so the public header
matches on the first paint. The public loaders project the five
visitor-private Artwork fields out of the page before the data is embedded, so
the Owner's notes, condition and money do not appear in the source.

**The server graph is bundled and the viewer routes are client-only.** The
client and server builds are separate Vite artifacts; the server build inlines
React, React Router, Mantine and the app, and the Lambda package keeps its
small native dependency set. The PDF viewers stay behind a client-only
boundary, so the PDF renderer and parser never enter the server graph. The
Lambda entry imports the server artifact lazily, and the build smoke renders one
page through the packaged artifact.

## Considered options

**Keep the static shell and inject the head server-side.** This was the spec's
original deferred half. It keeps `index.html`, but it needs a second copy of the
route-to-string logic, manual escaping and a rule for stopping the hydrated
client from duplicating the tags; and it still leaves the page body blank until
JavaScript runs, which is half the problem.

**Render only the app body and keep an `index.html` template.** The classic Vite
SSR shape. React 19 hoists metadata into a `<head>` the renderer controls, so a
body-only render either puts the tags in the wrong place or forces the same
injector problem. It also gives `Html` two owners for the static head.

**Leave the page client-rendered and accept generic previews.** Rejected: the
public pages are the product's link surface, and the empty first paint is a
real cost, not only a crawler one.

## Consequences

- The route tree moves from JSX `<Routes>` to a route array, and the public
  reads move from effects to loaders. The pure state folds stay.
- The app is served by a custom Vite setup in development: `appType: "custom"`,
  a dev middleware that calls the server entry, and Vite's HTML transform for
  the dev client. No second server or Node adapter is added.
- Authentication moves inside a root route, because the provider uses the
  router; it renders its children unconditionally and uses the seeded user
  until the client session resolves.
- `<Navigate>` is a no-op on the server. The catch-all address becomes a loader
  redirect; the signed-out manage, signed-in login and consent guards stay
  client transitions and keep their router state.
- Every page request pays the renderer's first import after a cold start;
  API-only traffic does not. The build smoke and a deploy measurement make the
  cost visible.
- No rendered page is shared-cached while the public header renders the
  member's session and an Access grant changes the body.
- A failed public read is a `500`, not a disguised `404`: the page says the
  problem is ours rather than telling a visitor a document does not exist.
- Mantine moves to the release that fixes its render-time random key and its
  AppShell context identity; the manage view's stored preference and viewport
  column count are seeded from server-safe defaults so hydration agrees.
- The API's wire shape and the database are unchanged. Audience-gating the
  visitor-private Artwork fields in the serializer remains a separate API
  decision; this record only keeps them out of the page.
