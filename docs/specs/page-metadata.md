# Page metadata

**Status: implementation-ready.** This is the contract for the app's page
head: the document title on every route, and the description and Open Graph
tags on the landing page and the public views. It is precise enough to
implement without further design decisions.

The page is rendered on the server as a complete HTML document, so the head is
in the response a social crawler or a visitor without JavaScript reads. The
serving model is [ADR-0020](../adr/0020-the-page-is-rendered-on-the-server.md);
the implementation ticket is [#456](https://github.com/mixcas/arcula/issues/456).
The route table below is unchanged, and both the server render and the hydrated
client read it.

The product vocabulary is [GLOSSARY.md](../../GLOSSARY.md)'s: **Catalogue**,
**Artwork**, **Selection** and **Visitor**. "Page metadata" is not a domain
term, so it is not added there; the HTML title is the browser's name for the
page, and an Artwork's `title` keeps that word to itself in code.

Two access facts shape the states below: a Catalogue is the visitor gate
([ADR-0003](../adr/0003-the-collection-gates.md)), and a password is a second
condition on a public Catalogue or Selection, never a third visibility state
([ADR-0005](../adr/0005-a-password-is-a-second-condition-on-a-public-collection.md)).
The public pages' status union is `apps/web/src/public/publicState.ts`;
a Selection's is the same union and folds there, with its reads in
`apps/web/src/public/publicSelectionLoaders.ts`.

## What it is

A page's `<title>` is its name in the browser tab, the bookmark, the history
entry and the screen-reader announcement. Every route has one. It is the page's
subject, then at most one parent, then `Árcula`; the em dash is the separator
the landing page already established.

The landing page and the three public `ready` states also carry a description
and the Open Graph tags the landing declares: five tags, no image, no
Twitter-specific family. They are rendered into the server's response, so a
link-preview crawler and a visitor without JavaScript see them; the hydrated
client keeps them current as the visitor moves between pages.

The visible heading and the page head are separate: a skin never renders the
head, and a page whose document is not loaded still has a tab. This spec owns
the strings; the components that render them point here rather than restating
the table.

## The title

The rule, in order:

1. A document's **own page** names the document: `Flores Solares — Árcula`.
2. A page that **views or acts on** a document names the page type, then the
   document: `Catalogue settings — Flores Solares — Árcula`.
3. A page **under** a document names the child, then the parent:
   `Estudio en rojo — Flores Solares — Árcula`.

A document that has not loaded contributes nothing, so a page whose subject is
that document renders `Árcula`; a page with a static subject keeps it alone
(`Catalogue settings — Árcula`) and gains the parent when it arrives. A locked
public page names the document the lock screen already names; a private,
not-found or failed read renders `Árcula` and names nothing, because the name is
not server-side and a page that cannot be shown should not be published.

The title names the **document**, not the mode: `/manage/catalogue/x` and
`/catalogue/x` carry the same title, as do an Artwork's manage and public
pages and a Selection's. The mode is on screen; the tab's job is identity. If a
mode prefix is ever wanted, the three manage rows below gain one and lose the
document's name — that is a deliberate change, not an oversight.

Sentence case applies to every title: `Catalogue settings`, not `Catalogue
Settings`; `Log in`, not `Log In`. Document names are used as authored. The
brand is `PRODUCT_NAME` from `@arcula/shared`, never a literal.

### The route table

A parenthetical is the title before the named document arrives. "Brand" means
the page renders `Árcula`; every route has exactly one title element.

| Route                                       | Title                                                                                     | Description / OG                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `/`                                         | `Árcula — Art catalogue management`                                                       | landing description; OG `website` at `/`                                                      |
| `/login`                                    | `Log in — Árcula`                                                                         | —                                                                                             |
| `/signup`                                   | `Create your account — Árcula`                                                            | —                                                                                             |
| `/consent`                                  | `Connect <app> — Árcula` (`Connect an app — Árcula` before the request)                   | —                                                                                             |
| `/reset-password`                           | `Reset your password — Árcula`                                                            | —                                                                                             |
| `/reset-password/:token`                    | `Set a new password — Árcula`                                                             | —                                                                                             |
| `/invite/:token`                            | `Invitation — <catalogue> — Árcula` (`Invitation — Árcula` before the preview)            | —                                                                                             |
| `/manage`                                   | `My catalogues — Árcula`                                                                  | —                                                                                             |
| `/manage/catalogue/new`                     | `New catalogue — Árcula`                                                                  | —                                                                                             |
| `/manage/profile`                           | `Account — Árcula`                                                                        | —                                                                                             |
| `/manage/catalogue/:id`                     | `<catalogue> — Árcula` (brand before)                                                     | —                                                                                             |
| `/manage/catalogue/:id/deleted`             | `Deleted artworks — <catalogue> — Árcula`                                                 | —                                                                                             |
| `/manage/catalogue/:id/artwork/add`         | `Add artwork — <catalogue> — Árcula`                                                      | —                                                                                             |
| `/manage/catalogue/:id/selections`          | `Selections — <catalogue> — Árcula`                                                       | —                                                                                             |
| `/manage/catalogue/:id/selection/:sid`      | `<selection> — <catalogue> — Árcula` (brand before)                                       | —                                                                                             |
| `/manage/catalogue/:id/pdf`                 | `Catalogue PDF — <catalogue> — Árcula`                                                    | —                                                                                             |
| `/manage/catalogue/:id/selection/:sid/pdf`  | `Selection PDF — <selection> — Árcula`                                                    | —                                                                                             |
| `/manage/catalogue/:id/artwork/:aid`        | `<artwork> — <catalogue> — Árcula` (brand before)                                         | —                                                                                             |
| `/manage/catalogue/:id/settings/:tab?`      | `Catalogue settings — <catalogue> — Árcula`                                               | —                                                                                             |
| `/manage/catalogue/:id/import/csv`          | `Import artworks from CSV — <catalogue> — Árcula`                                         | —                                                                                             |
| `/manage/catalogue/:id/import/pdf[/:jobId]` | `Import artworks from PDF — <catalogue> — Árcula`                                         | —                                                                                             |
| `/catalogue/:id`                            | `<catalogue> — Árcula` (brand before; locked names it)                                    | own description or none; OG `website` at the canonical Catalogue path                         |
| `/catalogue/:id/artwork/:aid`               | `<artwork> — <catalogue> — Árcula` (brand before; locked names the Catalogue)             | `<artwork> by <artist> — from the catalogue <catalogue>.`; OG `article` at the canonical path |
| `/selection/:sid`                           | `<selection> — <catalogue> — Árcula` (brand before; locked names it)                      | own description or none; OG `website` at the canonical Selection path                         |
| `/selection/:sid/artwork/:aid`              | `<artwork> — <selection> — Árcula` (brand before; locked names the Selection)             | `<artwork> by <artist> — from the selection <selection>.`; OG `article` at the canonical path |
| `/selection/:sid/pdf`                       | `Selection PDF — <selection> — Árcula` (`Selection PDF — Árcula` before; locked names it) | —                                                                                             |
| `/catalogue/:id/pdf`                        | `Catalogue PDF — <catalogue> — Árcula` (`Catalogue PDF — Árcula` before; locked names it) | —                                                                                             |
| `*`                                         | redirects to `/`                                                                          | —                                                                                             |

The route `/manage/profile` is called **Account** by the page and the account
menu; the path is history, not copy. The import titles use the page heading
("Import artworks from CSV"), not the menu's shorter "Import from CSV". The PDF
viewers put the page type first because that is what distinguishes them from
the document's own page, and their bar already uses `Catalogue PDF` and
`Selection PDF` as the subtitle.

The names come from the documents the page already loaded: `catalogue.name`,
`selection.name` (manage) or `selection.selection.name` (public),
`artwork.title`, `invitation.preview.catalogue.name`, and `request.client.name`
on the consent screen. A name is trimmed; a blank segment is dropped; if every
segment is blank the page renders `Árcula`.

## Description and Open Graph

Only the landing page and the public `ready` states carry these tags. Manage,
auth, invitation and the PDF viewers render a title and nothing else: they are
either authenticated, recipient-specific, or a viewer of an export.

The tag set is the landing's, and only this set:

- `<meta name="description">`
- `og:title` — the full page title, brand included
- `og:description`
- `og:url`
- `og:type` — `website` for the landing, a Catalogue and a Selection;
  `article` for one Artwork

No `og:image` and no Twitter tags. There is no stable absolute image URL to
publish: media URLs are relative API-proxy paths, and a protected document's
photo needs a grant cookie that a crawler will not send. Twitter/X reads Open
Graph, so a second tag family buys nothing.

`og:url` is the configured origin plus the canonical path built from the
loaded document — `catalogueSlug`, `selectionSlug` and `artworkSlug` from
`@arcula/shared` — never the requested path, so a non-canonical address still
publishes the canonical URL. The server serialises the origin into the page and
the head reads it on both sides; it never reads `window.location`. The
configured origin is the only correct host for a self-hosted instance; the
landing's hardcoded `https://arcula.art/` in `LANDING_METADATA.url` is removed.

The description is the document's own words or a factual line:

- **Catalogue and Selection:** own `description`, whitespace-collapsed, omitted
  when blank. No truncation; consumers truncate.
- **Artwork:** `<title> by <artist> — from the catalogue <catalogue>.` on a
  Catalogue's page, and `… from the selection <selection>.` on a Selection's.
  "catalogue" and "selection" are lowercase in running prose; the em dash is
  the product's, used once.

The artwork document's visitor shape carries `notes`, `provenance`,
`condition`, `acquisitionPrice` and `currentValue` because the serializer's
`presentTextFields` is not audience-gated. **None of them may become the
description.** The owner's annotations, the work's condition and its money are
not the page's public introduction. The public loaders also project those five
fields out of the data before the server embeds it, so they do not appear in the
page source either.

A Catalogue or Selection without a description gets no `description` and no
`og:description`; the other three tags are still published. A description tag
is never rendered blank.

## The page

There is no HTML shell any more. A single `Html` component renders the complete
page on the server and is the tree the client hydrates: `<html>`, `<head>`,
`<body>`, the Mantine color-scheme script and HTML props, the icon set, the
manifest, the fonts, the theme color, the no-script message and the
bootstrapped origin and session. It renders no description; a page's head is
the only one. The component is called `Html`, not `Document`: in this product
"document" means an uploaded Artwork document, the same reason the head
component is `PageHead`.

Exactly one head component renders per route. No layout renders a default title
to be overridden. The page's head renders exactly one `<title>`; when its
subject has not loaded, or the read is private, missing or failed, it renders
`Árcula` explicitly rather than nothing, because there is no static shell title
left to stand in and a titleless page shows its URL. A render failure answers a
small hardcoded error page carrying the brand title — the only page that does
not come from React.

The public pages render the head **outside** their status branches — one
component fed by a pure fold over the state union — so a locked, private or
failed state cannot forget it, and the fold is testable without a render. On
the public content routes the fold is fed by the route loader, which has the
document before the first render.

## The shape

The implementation lives in a new `src/metadata/` folder under `apps/web`:

```
apps/web/src/metadata/
  pageTitle.ts    the pure composer: pageTitle(subject, parent?) trims,
                  drops blanks, joins with " — ", appends PRODUCT_NAME,
                  and answers null when nothing is left
  publicMeta.ts   the pure folds over a public page's state, per document,
                  returning { title, description?, og? }; a null title means
                  the brand title and no description or OG
  PageHead.tsx    renders at most one <title>, the description and the OG
                  set; reads the origin from the render context; renders the
                  brand title when the title is null
  pageOrigin.tsx  the render-context origin: PageOriginProvider and
                  usePageOrigin, fed by the host's bootstrap origin — the head
                  never reads window.location
```

The page wrapper (`Html`) and the two entries sit beside them under `apps/web`:
`entry-server.tsx` renders the wrapper and the router, `entry-client.tsx`
hydrates the same tree, and the wrapper owns the static head that `index.html`
used to carry. `apps/web/src/server/errorPage.ts` is the one document React
does not render; the API host keeps a second copy for an entry that fails to
import, before React is reached.

The public states live in `apps/web/src/public/`: `publicState.ts` (the pure
folds and the shared `PublicState`/`PublicSelectionState` shape),
`publicLoaders.ts` and `publicSelectionLoaders.ts` (transport, sequencing and
status), and `publicArtworkProjection.ts` (the visitor-private field boundary).

The landing passes its own complete title and description through the same
component.

The pages call it with the data they hold. The auth pages, the invitation, the
consent screen, the PDF viewers and the manage pages compose their strings
directly; the public pages pass their loader state to a fold. Skins continue to
own presentation and never the head.

## Tests

- **Node:** `pageTitle` for subject-only, subject-and-parent, and all-blank;
  the public folds across every status — `ready` with and without a
  description, `locked` with and without a name, `loading`, `private`,
  `notFound`, `error`, `invalid` — plus the canonical path and the
  `website`/`article` split.
- **Server rendering:** the server entry renders one public Catalogue, Artwork,
  Selection and Selection Artwork with a fake read transport and fixed assets;
  assert exactly one `<title>`, the five tags, the configured origin, the
  canonical URL, the status, the session-seeded header and the projected public
  data, and the brand on private, not-found and error. A private Catalogue's
  name and description are absent; a locked one is named. A private or hidden
  Selection is asserted as `404`, a locked Selection as `403` — the tests must
  never expect a `403` for a Selection the API hides. A failed read is asserted
  as `500` with the brand, not as a fake document.
- **Static-flow rendering:** the same entry renders `/manage`, `/login`,
  `/signup`, `/reset-password/:token`, `/consent` and `/invite/:token` as
  complete documents; assert one contract title (including each fallback),
  `200` and `private, no-cache`. These routes preload nothing, so this is the
  regression that proves the frame and head are rendered, not only the public
  content.
- **HTTP host:** the existing SPA-serving suite, with a fixture renderer,
  proves document addresses reach the renderer, its status and headers pass
  through, API and OAuth-discovery addresses never do, hashed assets still
  serve and a render failure answers the error page.
- **Hydration:** the server document, the same bootstrap and jsdom; assert no
  recoverable errors and one title.
- **Build:** the Lambda smoke renders one page through the packaged artifact.
- **Mutation bar.** Each assertion must fail when the line it claims to cover
  changes: the brand suffix, the description source, the `ready` gate, the
  `article` type, the canonical path, the omitted blank description, the
  session seed, the origin and the public projection. A test that fails only
  when React or jsdom changes is not wanted.

## Out of Scope

- **Streaming the response progressively.** The API Gateway HTTP API buffers a
  Lambda response; a Function URL with response streaming is a separate
  infrastructure change.
- **`og:image`** — no stable absolute URL, and the media proxy is
  cookie-gated.
- **Twitter card tags and `og:site_name`.**
- **`robots`/`noindex`** on manage and auth pages.
- **JSON-LD and other structured data.**
- **The PDF document's own metadata** — the export already has its title and
  filename.
- **Mail templates, the manifest and the MCP surface.**
- **Data-complete server rendering of manage routes** — the dashboard,
  editors, import and settings stay effect-loaded and get a server-rendered
  skeleton only.
- **Server-side redirects for the signed-out manage, signed-in login and
  consent guards** — they stay client transitions and keep their router state.
- **Audience-gating the API serializer** for the five visitor-private Artwork
  fields. The web projects them out of the page; changing the wire response is
  a separate API decision.
- **Shared or CDN caching of rendered pages.**
- **Search indexing, sitemaps and canonical redirects** for non-canonical
  addresses.
- **Write actions from the server renderer.**

## Serving

The page is rendered by the web's server entry. The Lambda host calls it with
the request cookies, the resolved session, the configured origin, the client
asset URLs and an in-process read transport; the Vite dev middleware calls the
same entry, so development and production render the same tree. The web package
never imports the API package.

Every route's page is rendered; only the public content routes preload their
document. Ready pages answer `200`. The refusal status is the API's real
answer, which differs by document: a private or locked **Catalogue** answers
`403` (a lock names it, a private one names nothing); a locked **Selection**
answers `403`; a private or hidden **Selection** answers `404`, because the API
folds it into the same not-found as a deleted one so the address cannot confirm
it exists — the page never invents a `403` the API did not answer. Not-found
and invalid addresses answer `404`, and a failed public read answers `500`
rather than dressing a broken read as "not here". Every page is `private,
no-cache`. The catch-all address is a loader redirect to `/`. The signed-out
`/manage`, already-signed-in login and consent guards remain client
transitions: the server renders the frame and the browser redirects with the
router state.

The session is seeded into the render as the core user, never its token, so the
public header matches on the first paint. The PDF viewers stay client-only,
with only their page head rendered by the server. The route table above is the
contract for both sides.

## Further notes

- **Why the whole page.** React 19 hoists a page's title and metadata into a
  `<head>` the renderer controls. Rendering the whole page keeps one owner for
  the head, makes the server and hydrated output identical, and removes the
  "does the client add a second tag?" question a string injector would create.
- **Why not inject into the old shell.** That keeps `index.html`, but it needs
  a second copy of the route-to-string logic, manual escaping and a rule for
  stopping the hydrated client from duplicating the tags; it also leaves the
  page body blank until JavaScript runs.
- **Why a loader, not an effect.** The server cannot run an effect, so the
  public reads move into route loaders; the lock screen re-runs its loader
  after the grant cookie is set.
- **Why not an effect for the title.** The landing page already renders
  `<title>` through React 19's hoisting, and its comment says why: state-driven,
  no timing, and it unmounts with the route. A `document.title =` effect runs
  after paint, can race a navigation and has to restore what it overwrote.
- **Why not a route table read by the layout.** A static label cannot see a
  loaded Catalogue, Artwork or Selection; a context set by pages would be a
  second source for the same fact, and one title element cannot be overridden
  without duplicating it.
- **The naming.** The components are `PageHead` and `Html`, not
  `DocumentTitle`/`Document`: in this product "document" means an uploaded
  Artwork document.
- **Why no shared cache.** The public header renders the member's account menu,
  and an Access grant changes the body of a Protected page, so a rendered page
  is per-response.
- **One home.** The route table is here, not in the components. A string change
  is a spec change; a component comment points here.
