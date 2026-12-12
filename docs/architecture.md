# Architecture map

The module-level map of the repository: what each file in the API, the shared
contract, the web app, the database and the stack owns. `AGENTS.md` is the
working guide (commands, branches, validation); `DESIGN.md` is the as-built
design record the map points into, including the request path.

## Where things live

**`apps/api/src/`**

- `app.ts` — the Hono app: the error envelope, the `www`→configured-origin
  redirect, CORS, route mounting, `/.well-known/*` routed to the auth handler
  and `/api/mcp` to the agent guard. `main.ts` runs it under Bun; `lambda.ts` is
  the Lambda handler. `env.ts` reads the configuration once and derives the MCP
  resource (`mcpResource`); `responsePolicy.ts` holds the pure decisions
  derived from it.
- `access.ts` — the access verdicts, pure over loaded rows: the membership
  fact (owner, collaborator, nobody) and the visitor rule (the catalogue is
  the only gate, with an Access grant as the second condition on a Protected
  one); `authorize.ts` loads the catalogue, the viewer's membership row and
  the row each route acts on, reads the grant (`grantHeld`, from the cookie
  named for that catalogue) where a visitor needs one, and answers the one
  write question — `requireMemberCatalogue` / `requireMemberArtwork`, owner or
  collaborator — that every write path asks.
- `grants.ts` — the Access grant's pure facts for both gates: `mintGrantToken`,
  `hashGrantToken`, `grantCookieName`, `selectionGrantCookieName` and
  `isGrantUsable` (not past `expiresAt`); `GRANT_TTL_MS` (twelve hours) is the
  one number behind both the cookie's `Max-Age` and the row's expiry. No
  database and no Hono — the unlock routes mint and store, the read paths load
  the row and ask this.
- `unlock.ts` — the shared unlock sequence: `unlockProtected` answers conflict,
  spends the throttle claim, checks the password, clears the debt and mints and
  stores the grant, in that order; `heldGrant` is the one "is this grant held?"
  lookup. A gate supplies an `UnlockScope` — its noun, its cookie name and its
  four table operations — so the sequence carries no table name and no gate
  conditional. Both scopes live here, the Catalogue's and the Selection's. No
  Hono type: a route keeps its loader, body parse, cookie and 201.
- `cataloguePassword.ts` — hashing (`hashPassword`) and the check
  (`verifyPassword`) for a catalogue's password.
- `catalogueScope.ts` — the membership scope the reads share: the left join
  to the caller's collaborator row and the live-catalogues where-clause — the
  catalogues the caller owns or collaborates on — used by the signed-in
  `/catalogues` list and the Artist Name aggregate so the two cannot drift.
- `unlockThrottle.ts` — the throttle's policy and nothing else: `UNLOCK_WINDOW_MS`
  (ten minutes, **fixed**, and why not sliding) and `unlockWindowStart`, which
  floors an attempt to the window it belongs to. `clientAddress.ts` — the
  address the counter is keyed by: the Lambda entry writes the gateway's
  `sourceIp` into `x-arcula-client-ip` with `set`, so a client cannot choose its
  own, and no forwarding header is ever trusted; locally the header is absent
  and every attempt shares one bucket.
- `artworkRead.ts` — the single read path for Artworks: one work (the
  Catalogue, the work, its photos, documents and Variants), or a Catalogue's
  list — live, or the member-only Deleted one, most recently deleted first —
  loading the Catalogue and each child table once for the whole page (at most
  five queries, six for a collaborator's membership row) and returning ok,
  not-found, unauthorized or forbidden for the list. The live list also takes
  an optional member-only search (`q`) and the structured query — filters over
  the ten text fields plus `status`/`availability`, `sort`, `limit`/`offset`
  and `facets` — both applied to the rows the list already read, after the
  verdict: drafts included for a member, deleted works never, published works
  only for a visitor. The free text, the filters and the facets read only the
  fields the Catalogue records. A page answers `{ artworks, total, limit,
offset }` and the facets counted over the filtered set. The verdict is
  `access.ts`'s over rows the module loads through `authorize.ts`, with the
  request's grant validity handed in as a fact; the module carries no Hono type
  and the route owns the wire code. The save routes read their work back
  through it.
- `artworkFieldRefusal.ts` — the one refusal a save earns when it names an
  Artwork field its Catalogue turned off: `assertArtworkFieldsEnabled` resolves
  the Catalogue's enabled set through the shared registry and throws
  `field-disabled` (400), with the offending fields in `error.fields` and named
  in the message. The create and update artwork routes call it after parsing and
  before the transaction opens, so a refused save moves no row.
- `artistNames.ts` — the caller's Artist Name suggestions for the artwork form:
  the aggregate read over live works in the live catalogues the caller owns or
  collaborates on (the caller scope recorded in
  [ADR-0009](docs/adr/0009-artist-name-suggestions-are-caller-scoped.md)), and
  the pure collapse of case and accent variants to one most-used spelling,
  ordered by use then display name and silently capped at 2,000. No Hono type;
  the route owns the wire and `401`, and the future curated index can replace
  the module's source behind the same contract.
- `legacyAddress.ts` — the pre-SPA redirect for old page addresses: a
  legacy-shaped id segment on a `/catalogue/` or `/manage/catalogue/` page
  derives its short id, and the request answers a 308 only when every derived
  target already exists. Before the recorded #436 rename the target is absent
  and the old URL falls through; after it, the old address redirects with its
  slug and query string intact. A short address is untouched.
- `spa.ts` — refuses `/api/*` and `/.well-known/*` (never the app shell),
  serves the built assets from `WEB_DIST`, and renders every other page through
  the lazily imported web server entry: a complete HTML document, with the
  public reads done in-process through the same Hono app and the session,
  origin and asset URLs supplied by the host
  ([ADR-0020](docs/adr/0020-the-page-is-rendered-on-the-server.md)). A render
  failure answers the hardcoded brand error page.
- `auth.ts` — the Better Auth instance (Drizzle adapter), with `jwt()`, `mcp()`
  and `cimd()` for the agent surface and `bearer()` only outside a deployment.
  `session.ts` resolves the caller.
- `mcp/` — the agent surface, with no Hono type in a tool: `guard.ts` verifies
  the access token and reads the `(sub, clientId)` consent row (touching "last
  acted" at most once a minute), `server.ts` is the per-request Streamable HTTP
  transport (`legacy: "reject"`, `responseMode: "json"`), `dispatcher.ts`
  parses a tool's arguments and claims the account's write before `call`,
  `tool.ts` declares one, `registry.ts` lists the groups and `tools/` holds
  `catalogues`, `artworks`, `media` and `import`. A tool may answer a neutral
  image result — bytes, a media type and a caption — which the transport turns
  into an image content block with the caption beside it; no dispatcher or tool
  signature gains an MCP type.
- `agentLimiter.ts` — the write allowance's policy and claims: a rolling
  20-write / 20-second window summed from whole-second rows, and five imports
  per UTC hour, both in `account_write_windows`, keyed by the verified subject.
  Reads never call it.
- `catalogueWrite.ts` · `artworkWrite.ts` · `artworkRows.ts` ·
  `artworkSequence.ts` · `artworkImport.ts` — the write cores an agent and a
  route share: create/update a Catalogue with the tier cap, create/update an
  Artwork's fields, the row upserts and `artworkSchema`→insert mapping a save
  and a PDF confirmation both need, the sequence writer that promotes, orders
  and deletes entries after commit, and import a batch with its per-row verdict
  and one transaction. They take a user id, not a Context.
- `artworkMedia.ts` · `photoAppend.ts` · `artworkPhotoRead.ts` ·
  `remoteImage.ts` — the media cores the routes and the agent's photo tools
  share: reservation (presign), process and discard as functions of a user id;
  the photo reservation, completion and append with the ten-photo cap and the
  retry no-op; the vision read that picks the first photo or a named entry and
  the `large` → `medium` → `square_lg` Variant; and the guarded remote fetch
  plus the URL attach that ends in the same pipeline. None imports a Hono type.
- `catalogueList.ts` · `catalogueCounts.ts` · `catalogueCovers.ts` — the
  Catalogue reads: the signed-in owned-or-shared list
  (`catalogueScope.ts` is the filter; each row's role and a shared row's owner
  name, the live `artworkCount` from the grouped count, and `coverUrls` — the
  newest-first authenticated media URLs of up to four recent works' `square_sm`
  photos; the public list, the single read and the MCP summary stay plain), a
  Catalogue's live works by status (a member gets every status, a visitor
  published only), and the cover read itself: one bounded, ranked query per
  list, reduced in memory, four newest live works by `createdAt` then id with
  drafts included and deleted works absent, and a work with no photo or no
  usable `square_sm` Variant skipped so an older work backfills.
- `selectionWrite.ts` · `selectionRead.ts` · `selectionCovers.ts` — the
  Selection's write cores and reads: create, rename/describe/publish/protect and
  delete (one transaction that stamps the row, closes its grants and touches no
  work, photo or Catalogue), the member list, narrowed by an optional `q` that
  matches the name only and filtered before counts and covers are paid for, and
  carrying each row's live-work count and up-to-four card covers; the member
  read; and the public read (the Selection plus the source Catalogue's name and
  inherited skin/skinOptions — never its id, address or password state).
  `selectionCovers.ts` answers the covers in one ranked query per list: the
  first four works in `selection_works.position` then artwork-id order that have
  a usable primary `square_sm` Variant, backfilling past photo-less works, with
  catalogue-scoped media URLs because the list is member-only. The
  same two modules own curation: `addSelectionWorks` appends in the argument
  order and skips ids already present (a double click is harmless),
  `replaceSelectionWorks` states the whole list — the reorder and the remove,
  empty included — and both refuse an id that is not a live work of the source
  Catalogue and renumber to `0..n-1` in one transaction. `readSelectionWorks`
  is the one ordered works read for every audience: live works only, no status
  filter (Drafts are the point), ordered by position then artwork id, children
  taken from `artworkRead.ts`'s batched loader, and photo URLs carrying the
  Selection's media scope. `readSelectionArtwork` is the single-work read over
  the same batched loader and serializer: the work must be live and have a
  curation row in this Selection, and every absence is one `null` the route
  answers as 404. The write cores take a user id and import no Hono type; a
  password write revokes every grant in the same transaction.
  `selectionAccess.ts` is the pure verdict
  (`canSeeSelection` ignores the source Catalogue's visibility; its deletion is
  the loader's join), `grants.ts` owns both gates' cookie names over the shared
  token algebra, and `authorize.ts` owns `loadSelection`,
  `loadSelectionWithCatalogue`, `memberSelectionFor`, `readableSelectionFor`
  (a non-challenge refusal folds to the visitor's not-found) and
  `selectionGrantHeld`. There is no cap and no media: a Selection references
  works and owns no bytes.
- `pdfSettingsRead.ts` · `pdfSettingsWrite.ts` — the PDF settings' shared API
  halves: the read validates one stored column and answers the settings or
  `undefined` (a malformed row is ignored wholesale, never thrown on), and the
  write replaces the whole nullable column and stamps `updatedAt` for either
  entity kind. Neither imports a Hono type; the route owns membership, the body
  parse and the envelope.
- `connectionList.ts` · `consentQuery.ts` — the account surface's pure halves:
  one row per client collapsed to the newest "last acted", and the signed
  consent query's rebuild and verification plus the `https:`-only client link.
- `pdfImport/` — the PDF import's cores, each taking a user id and importing no
  Hono type: `jobs.ts` creates the job (one active per account and Catalogue,
  seven-day expiry; the create body's name, byte size and page count are the
  resume identity), saves the transcript and the server-owned 20-page chunk
  plan before analysis, and mints the destination artwork ids into
  `confirmPayload` before confirmation; `analyze.ts` owns the chunk window
  (`20` pages, one-page overlap) and the per-chunk model call with its one
  repair retry and bounded 429/5xx backoff; `merge.ts` joins a work split
  across the overlap on normalised `title + artistName` and flags ambiguous
  `"Untitled"` pairs; `adapt.ts` strips the fields the Catalogue does not
  record into `skippedFields` and prefills a Portfolio's blank `artistName`;
  `quota.ts` counts the account's jobs created in the current UTC day;
  `presign.ts` signs one batch of candidate originals, `square_sm` review
  thumbnails and scanned-page renders under the job's staging prefix;
  `link.ts` is the pure deterministic linker (page sets, caption proximity and
  the 1.5× margin, no candidate assigned twice); `confirm.ts` replays the saved
  payload into Published works owned by the Catalogue's owner, promotes each
  kept photo with Sharp into the six WebP variants, writes `artwork_photos` at
  array order, sweeps the job prefix and stamps `importedAt`, updating
  `confirmProgress` per row; `worker.ts` orchestrates the analyze, confirm and
  retry actions and persists the chunk plan after each chunk so the read step's
  window advances; `dispatch.ts` self-invokes the Lambda
  asynchronously in a deployment and runs the worker in-process in Bun dev;
  `openRouter.ts` is the one outbound transport, with `prompt.ts` and
  `transcript.ts` its pure input.
- `invitations.ts` — the pure token algebra (`mintInvitationToken`,
  `hashInvitationToken`) and the two questions the routes ask
  of a row: `isInvitationUsable` (pending and not past `expiresAt`) and
  `isInvitationResendable` (pending, and the last issue older than the
  60-second cooldown — expiry is deliberately not part of it).
- `routes/` — `catalogues` (the reads, the settings write — the Artwork fields
  deviations included — `…/unlock`, the import, which strips a field the
  Catalogue does not record before validation, the Deleted list and the batch
  delete/restore), `access` (the access
  read, removal, leaving and transfer), `invitations` (create,
  resend, revoke, public preview, accept, decline, the invitee's inbox and
  in-app decline), `artworks` (create and update; the write half of a save lives
  in `artworkSequence.ts`), `selections` (the Catalogue's Selections list with its
  optional name search and card covers, create, read,
  rename/describe/publish/protect and delete, plus the flat public read, the
  ordered works read, the single curated work and unlock), `artistNames` (the
  caller's suggestion read), `connections`
  (the verified consent request, the account's Connections and Revoke), `me`,
  `pdfImport` (create, batch presign, read, analyze, retry, confirm: the member
  job surface that stores the transcript, positioned page text and scanned
  page renders, claims the daily analysis quota only for a first analysis, and
  dispatches the worker — a retry re-runs failed chunks without spending a
  second slot), `media` (the object proxy: the Catalogue's verdict, the Selection's photo scope, and documents members-only), `artworkMedia` (the presign and process routes: the
  browser PUTs the bytes straight to storage under the caller's own staging
  prefix, and process is the point the server validates them —
  [ADR-0012](docs/adr/0012-media-uploads-go-direct-to-storage.md)).
- `media/` — `keys.ts` (the object-key algebra), `pipeline.ts` (Sharp),
  `populations.ts` (what distinguishes photos from documents: tables, variants
  and key shape; the caps and types are the shared guard's),
  `declaredUpload.ts` (one refusal envelope for the single-artwork and PDF
  presign declarations), `variants.ts` (the geometry), `promote.ts`
  (staged → final), `stagedName.ts` (the original's filename, the one thing
  that rides a signed header rather than a key or a query), and
  `remoteImagePolicy.ts` (the pure SSRF verdict the guarded fetch asks before
  any connection: scheme, address class in both families, redirect, content
  type and byte-cap rules; the resolver is injected for the local HTTPS
  fixture), and `remoteImageName.ts` (the display name a fetched URL gives: its
  last path segment, or "untitled").
- `email/provider.ts` — SMTP locally, Resend in production. Sharing adds exactly
  two mails, the invitation and the ownership-transfer notice; a provider
  failure surfaces as `emailSent: false`, never as a failed write.
- `storage.ts` — the S3 client (`S3_ENDPOINT` is required; it refuses a default)
  and `presignPut`, the short-lived single-object URL the browser PUTs a staged
  original to ([ADR-0012](docs/adr/0012-media-uploads-go-direct-to-storage.md)).

**`packages/shared/src/`** — the contract: `schemas/` (access, artwork,
artworkImport, artistNames, catalogue, connection, invitation, document, media,
pdfImport, selection, user),
`artworkFields.ts` (the Artwork fields registry: the thirteen togglable keys,
the two fixed ones, the per-Kind defaults, `resolveArtworkFields`,
`normaliseArtworkFields` and `disabledArtworkFieldsIn`, the predicate the save
routes and the import share),
`artworkPhotos.ts` (the `order` invariant, `sortPhotos`/`reindexPhotos`, the
`photoUrl` ladder), `artworkSearch.ts` (the Catalogue search predicate over the
fields a Catalogue records — Title and Artist Name always, the other eight only
while enabled — the structured query's whole pure contract (the parse of the raw
parameters, the per-field filter predicate, the total order and the facet
counts), its caps, the query suffix helper and `normalizeSearchText`,
which Artist Name suggestions also collapse on), `caps.ts` (file caps + accepted
types, and the PDF import's 350 MB / 150-page / 300-candidate / 20-analyses
ceilings), `brand.ts` (`PRODUCT_NAME`, the accented name every place it stands alone
reads from — the wordmark, the mail sender and the drawn mail wordmark; the
domain and identifiers stay ASCII), `stagedUpload.ts` (the headers a staged presigned PUT signs — the list
the media bucket's CORS rule must allow, read by path from `infra/cdk`'s test
because that package is not a workspace member), `limits.ts` (the
per-tier catalogue cap), `pdfFallback.ts` (the Catalogue PDF fallback face's
character rule — `pdfFallbackCharacters`, the distinct code points above
U+007F, ascending, and `pdfFallbackChunks`, that string split by code point at
`MAX_PDF_FALLBACK_CODE_POINTS`; the web export and the API subsetter both read
it, so the two sides cannot drift),
`pdfSettings.ts` (`PdfSettings`, the whole configuration a Catalogue's or a
Selection's PDF is printed with; stored nullable, where null means never
configured and resolves to the shipped defaults at read time — the module owns
the enum vocabularies, the defaults, the validator the write route and the
public reads share, and `resolvePdfFields`, the source-ceiling resolution that
keeps money off unless explicitly enabled),
`email.ts` (`normalizeEmail`, the trim-and-lowercase both sides use),
`invitationTime.ts` (the invitation durations and the two questions the access
card asks of a row), `ids.ts` (the one mint — `ID_LENGTH`, `ID_ALPHABET`,
`MINTED_ID_SHAPE_RE`, `mintId`, plus the legacy rule `LEGACY_ID_RE`,
`isLegacyId`, `shortIdFromLegacy`; ten base62 characters, the recorded #436
operation shortened the legacy Catalogue and Artwork ids once),
`slug.ts`, `types.ts`. `schemas/artwork.ts` holds `artworkStatusSchema` and
`artworkAvailabilitySchema` (`available`/`reserved`/`sold`/`on-consignment`,
both pinned to their client types); the save schemas accept availability as
`.nullable()`, the create treating an absent key as null and the update as
"leave it alone", and the read schema makes it optional for a legacy document
written before the key existed. Every works read emits it because a visitor's
public PDF prints the saved field set; the public pages do not display it. The
API never validates it against the Kind; the
create and update routes refuse it only when the Catalogue's Artwork fields turn
it off. `schemas/catalogue.ts` holds `catalogueKindSchema`
(`portfolio`/`collection`/`inventory`, pinned to `CatalogueKind`) and
`artworkFieldDeviationsSchema`, the sparse map keyed by the registry's thirteen
names; the create schema accepts `kind` defaulting to `collection` and does not
accept the map, so a new Catalogue is its Kind's defaults with nothing stored,
and the update schema accepts the map nullable and optional, so an absent key
leaves the column alone. `schemas/document.ts`'s `catalogueReadSchema` carries
both, the deviations on every audience because the public PDF resolves them,
plus the validated `pdfSettings` the viewer applies; the API's serializer
validates a row against the three kind values (`catalogueKindOf`) and the
deviation map before emitting them, and omits a malformed PDF configuration
rather than failing the read.
`schemas/selection.ts` holds the Selection's wire and request shapes:
`selectionReadSchema` / `selectionRowSchema` / `selectionPageSchema` (the
member list, each row carrying its live-work count and the required
`coverUrls`, at most four in curator order, with the list route's optional name
`q`), the strict
`selectionCreateSchema` / `selectionUpdateSchema` (the update carries visibility
and the password's set-or-clear), `selectionWorksSchema` (append: at least one
minted id, a duplicate tolerated) and `selectionWorksReplaceSchema` (replace: an
empty list allowed, a duplicate refused, because the payload _is_ the list),
`selectionWorksReadSchema` (the ordered `{ artworks }` envelope both the manage
page and the visitor page parse), `selectionUnlockSchema`, and
`selectionPublicReadSchema` (the Selection document, including its own
`pdfSettings`, plus the source Catalogue's name and inherited
`skin`/`skinOptions`/`kind`/`artworkFields`). The read schemas
never carry
`passwordHash`; the member document's `isPasswordProtected` is the hash's
presence, derived at the serializer boundary, and the public document carries
neither the flag nor the source Catalogue's id. `slug.ts` gains `selectionSlug`
beside the Catalogue and artwork helpers.

**`apps/web/src/`** — `routes.tsx` is the route table; `entry-server.tsx` renders
the whole page and `entry-client.tsx` hydrates it; `Html.tsx` is the page
wrapper and owns the static head the old `index.html` carried; `metadata/` owns
the title/description/Open Graph table and its `PageHead`; the public routes
load their document in React Router loaders, so the head and body are in the
first response. `catalogueSurface.ts` is what a kind
means for the surface, as data: the kind's colour (`kindColor`, a literal union
the screens turn into a CSS variable through `kindColorVar`), the labels, the
four market-state words, whether the catalogue's name is the artist's name, and
`newArtworkForm` — what a create form starts as on one Kind, given the resolved
Artwork fields. `services/` are the API clients (`api.ts` is the transport);
`public/` is the public routes' shared data layer — `publicState.ts` holds the
status union and the pure folds (Catalogue, artwork and Selection),
`publicArtworkProjection.ts` strips the visitor-private artwork fields,
`publicLoaders.ts` owns the injected transport, the Catalogue read sequencing
and the `data(state, { status })` map, and `publicSelectionLoaders.ts` is the
Selection's own sequencing (its gate, then its works or its one work) — so a
public page reads through its loader, never a service on the server;
`auth/` is the Better Auth React client, and `auth/oauthResume.ts` decides that
a signed authorize query survives sign-in;
`components/auth/ConsentPage.tsx` is the Connection approval screen, and
`components/manage/AgentAccessCard.tsx` is the profile's endpoint and Connected
apps list; `telemetry/logRocket.ts` is the session-replay hook, redacted at the
client
([ADR-0011](docs/adr/0011-session-replay-is-redacted-at-the-client.md));
`components/landing/` is the landing page at `/` — its sections are bands
composed by `LandingPage.tsx`, with every sentence in `content.ts` and the four
brand values in `palette.ts`; `components/manage` and `components/catalogue`;
`skins/` is the public-view system. `types.ts` is the contract between the
shell and a skin: `SkinProps` is a union on `view` — `home`, `artwork`,
`selection` — carrying a `subject` (the presented document's name and optional
description, and on a Selection the source Catalogue's `catalogueName` as an
unlinked credit) plus the props that view has. `registry.ts` resolves a
Catalogue's stored skin and options; `basicx/` is the one skin. **Adding a
skin** is a folder plus one entry in the registry: implement all three views
and register them in `SkinDefinition`; read the `subject`, never a
`Catalogue` document; build every URL from the `artworkPath`/`selectionPath`
the shell passed in, because a `selection` has no `cataloguePath`; keep the
works in the order given (for a Selection, the curator's position order);
narrow `options` once through the skin's own function; use no portaled Mantine
component; set `pointerEvents: "auto"` on any link inside a fixed bar; and
test it with plain objects plus the carousel mock. A Catalogue's Selections
live in `components/manage/catalogue/SelectionsPage.tsx` (the Catalogue and
list load together, the address's `?q=` and its 300 ms commit, and the create
modal) over `SelectionsList.tsx` (the **Manage view** — Grid by default with the
remembered Table/Grid toggle — one Sort select, 25/50 paging, the shared ticks,
the page-scoped Select all, the count line and the delete dialogs).
`SelectionCard.tsx` is one Selection as a horizontal card and
`SelectionVisibilityBadge.tsx` the one home for Private/Protected/Public;
`layout/CardGrid.tsx` is the shared two-column grid the dashboard renders too,
and `ViewToggle.tsx` is the generalised Table/Grid control both manage surfaces
use. `selectionsSort.ts` orders the whole filtered list through `collator.ts`,
and `userSettings.ts` remembers the Selections view and sort beside the
artworks'. `SelectionPage.tsx` is one Selection — its settings block (name,
description, Private/Public/Protected and the password) and the delete
confirmation — over `SelectionWorksList.tsx`: the ordered works,
each row a thumbnail, title, artist, a Draft badge, a drag handle and a remove
control, with **Add artworks** opening a picker over the Catalogue's live artworks.
`curationOrder.ts` is the two pure folds both surfaces share — a drag's
`moveWorkIds` and the checked works' `checkedOrder` — and
`AddToSelectionModal.tsx` is the checked-works action: the Catalogue's
Selections plus a **New selection** entry, appending in the checked order. Both
pages canonicalise their address from
`selectionSlug` and call `services/selectionService.ts`, which parses every read
through the shared schema and folds a missing Selection to `null`; `getWorks` is
the one ordered read (the public address, which answers a member the member
audience and a visitor the visitor's), `getArtwork` is the single-work read
(404 → `null`), and `addWorks`/`replaceWorks` are the
curation writes. `selectionSettingsSave.ts` also owns the publish warning, as
two folds over the member read and the works the page holds: `publishRisk` is
the transition — a Selection that is not public becoming public while the
source Catalogue is not visitor-readable (`!isPublic` or `isPasswordProtected`) —
returning the Catalogue's state and the Draft count, and `catalogueRisk` is the
same fact while it stands, which the page shows as a dimmed line while the
Selection is public. Both return `null` when there is nothing to say, so the
warning never depends on the public read, which carries no Catalogue state. A
Selection's
public address is `components/catalogue/PublicSelectionPage.tsx` over
`publicSelectionLoaders.ts`: the same state union as the Catalogue's, a
`password-required` refusal folded to the shared `LockScreen`, the Selection
read before the works read (so a refusal never issues the second round trip),
the works passed through in the curator's order with Drafts included and no
badge or displayed availability (the read carries it for the public PDF), and
the skin rendered with the Selection's subject and
the source Catalogue's resolved options — never a link to the Catalogue.
`PublicSelectionArtworkPage.tsx` is the same shell for one work at
`/selection/{sid}/artwork/{aid}`, loaded by `selectionArtworkLoader`: both
segments parsed and canonicalised, one not-found for a refused Selection or an
uncurated work, and the skin's `selection` view with a one-element `artworks`
array.

`components/manage/import/pdf/` is the PDF import: `PdfImportPage.tsx` is the
lazy four-stage stepper (select a PDF, read it, review, import) at
`/manage/catalogue/{cid}/import/pdf[/{jobId}]`, and `steps/` are its four
panels. `pdfExtract.worker.ts` is the dedicated module worker, and only it
dynamically imports `pdfjs-dist`; `pdfPages.ts` is the page loop that reads
positioned text and painted images together, `transcript.ts` is the pure
positioned-text fold (top-edge order, `|` column gaps, running-header strip,
`--- page N ---` markers, a box per line), `pdfPainting.ts` walks the operator
list for image placements through the transformation matrix, and
`candidates.ts` is the pure candidate fold (the 160 px floor, content-hash
dedupe with every occurrence page, the 85% full-page flag, the 300 cap and the
JPEG/WebP choice) with `candidateEncoder.ts` as its canvas. `pageKind.ts` is
the 20-character text floor; a page below it is rendered by `scanRender.ts`
(1600 px long edge, JPEG at 0.82) through `scanRenderer.ts`, staged as a scan
and never folded into the candidates. `pdfRowModel.ts`
attaches live validation with the CSV pipeline's own `validateImportRow` while
keeping a row's `sourcePages` and non-blocking `possibleDuplicate`, and owns the
photo assignment state: an entry id on at most one row, ten per row, array
order as display order, with the confirm gate's duplicate and cap facts.
`photos/` is the review surface — the Photos column (primary thumbnail and
count), the manage list (reorder, remove, move to another row) and the derived
unassigned tray showing every unassigned photo and scan, where a scan waits as
`Page N scan` until the member moves it in by hand. `pageRanges.ts` is the review's page copy
(consecutive pages compressed into ranges), and `PdfReviewStep.tsx` also owns
the scanned-page notice and the failed-range banner whose retry re-runs only
the unread chunks. `PdfActiveJobBanner.tsx` is the bare route's Resume /
Discard prompt (a create conflict resolves to the same job), `jobPhase.ts` is
the expiry and status fold, and `pdfReviewState.ts` keeps the member's edits,
moves, reorders and added rows in a job-scoped `localStorage` draft: the server
stores the linker's rows, but reassignment is client state, so a reload merges
the draft over the job read, appends a row a retry added, and drops a photo id
the candidate/scan catalog no longer holds. Discard clears the draft, and so
does an `imported` answer. `services/pdfImportService.ts` owns
create/active/presign/stage/scan-stage/read/analyze/retry/confirm/discard — the
source PDF itself never crosses the wire.

`components/pdf/` is the export. `pdfDocumentResolver.ts` is the one pure
resolver from `(kind, title, description, catalogue name, works, source fields,
saved settings)` to the document's title, resolved printed fields, derived
geometry, page layouts and drawn strings; `pdfGeometry.ts` owns the margins,
deterministic wrapping, the two metadata columns, pagination, the contain/cover
placement and the grid capacity; `pdfPageLayout.ts` turns the plan into photo,
metadata and grid pages. `cataloguePdfPlan.ts` and `selectionPdfPlan.ts` own
membership and order — the Catalogue's published, live works under its four
orders, the Selection's live works with Drafts under the curator's order or its
own saved sort. `cataloguePdfDocument.tsx` is the one document component, and
`exportCatalogue.ts` the one run (photo pipeline, fallback fonts, abort
semantics, `pdf().toBlob()`), with `selectionPdfExport.ts` as the Selection's
thin adapter. `CataloguePdfPage.tsx` and `SelectionPdfPage.tsx` are the public
viewers, which keep the `pdf().toBlob()` path; `DesktopPdfDocument.tsx` is the
full-bleed iframe both share. `builder/` is the manage
surface: `PdfBuilder.tsx` is the shared draft shell, `PdfBuilderPanel.tsx` its
fixed-height action area with the options scrolling inside, and
`PdfCanvasPreview.tsx` paints the draft with pdf.js — one whole page at a time,
fitted by `pdfPreviewFit.ts`, with its own pager — while `pdfBuilderHeight.ts`
owns the shared viewport height. `options/` holds the cover, Catalogue-name
(Selection only), fields, page-setup segmented controls and sort select;
`usePdfBuilder.ts` the draft/Save/Reset/guards; and
`CataloguePdfBuilderPage.tsx` / `SelectionPdfBuilderPage.tsx` the two reads and
writes.

The Artwork fields registry (`@arcula/shared`) decides what the Add and Edit
forms render: a disabled field has no input, and the save omits its key rather
than clearing it, so a hidden value survives. Availability is one of those
fields — a Catalogue on any Kind may record it, the form offers the same four
states everywhere, and a new work starts Available when it is recorded. The
Add page also opens a Portfolio's new work credited to the portfolio's artist,
and it builds every Kind's form from that one resolved answer rather than
branching on the market state; a typed name wins, and the Edit page shows the
artist the work records.
The manage page and the Deleted view resolve `showAvailability` from the
Catalogue's Kind and stored deviations, not from the Kind alone, and no public
page renders availability at all; every works read emits it, because a visitor's
public PDF prints the saved field set.
The General tab's Artwork fields card edits the same resolved set, and its save
fold (`catalogueSettingsSave.ts`) normalises it back into the sparse map. The
Catalogue PDF's preflight filters its printed columns by the enabled set, and
the CSV import offers only enabled fields as mapping targets and names the
columns it skipped.

**`packages/db/src/index.ts`** — the Drizzle tables (`user`, `session`,
`account`, `verification`, `catalogues`, `catalogueCollaborators`,
`catalogueInvitations`, `catalogueAccessGrants`, `catalogueUnlockAttempts`,
`accountWriteWindows`, `selections`, `selectionWorks`, `selectionAccessGrants`,
`selectionUnlockAttempts`, `artworks`, `artworkPhotos`, `artworkPhotoVariants`,
`artworkDocuments`, `pdfImports`, plus the eight agent-access tables `jwks`,
`oauthClient`, `oauthResource`, `oauthClientResource`, `oauthRefreshToken`,
`oauthAccessToken`, `oauthConsent`, `oauthClientAssertion`) and the `schema`
object the adapter consumes. All four Selection tables are read and written by
the Selection feature: `0014_selections` shipped alone, ahead of the code that
uses them. `pdfImports` is a **PDF import** job — its uploader, target
Catalogue, lifecycle status, chunk and candidate payloads, merged result,
confirm payload and progress, expiry and imported stamp — and `0015_pdf_imports`
shipped alone, ahead of the `pdfImport/` routes and worker that read it.
The Drizzle entity is `catalogues` and the relation property is `catalogueId`,
but the physical Postgres tables keep their `collections` / `collection_*` names and the
physical column stays `"collectionId"` — a storage rename is a non-additive
migration (ADR-0010). The
two sharing tables are in the schema
and `catalogueCollaborators` is read on every
access question; the invitation routes write `catalogueInvitations`, while the
code that writes `catalogueCollaborators` covers acceptance, removal, leaving
and transfer, which swaps the two membership rows and rewrites the owner.
`catalogues.passwordHash` is the one password fact; `catalogueAccessGrants`
holds a grant's token hash and its expiry, and `catalogueUnlockAttempts` is the
unlock throttle's counter — `(ip, catalogueId, windowStart)` with `attempts`,
written and read by the unlock route alone. `accountWriteWindows` is the agent
limiter's counter — `(userId, bucket, windowStart)` with the two buckets
`write` and `import`, claimed by `agentLimiter.ts`. The eight agent-access
tables are the JWT and OAuth provider plugins', hand-authored against
`getAuthTables()`; `apps/api/tests/adapter.test.ts` asserts every model and
field the plugin declares exists. `0012_account_write_windows` and
`0013_agent_access` are additive and landed alone, ahead of the code that
reads them.
`packages/db/migrations/` is generated; hand edits are the documented exception,
and there are exactly three: a data backfill appended to the generated file, the
add-nullable → backfill → set-not-null sequence for a column that cannot be
added `NOT NULL` on an existing table, and a grant revoke drizzle-kit cannot
model — it renders schema, never grants, so `0006_enable_rls` appends its
guarded block by hand. The sharing schema is the worked example of the first
two: those migrations are described in `packages/db/README.md` and in
`DESIGN.md`'s data model; the third is in that README and `0006_enable_rls.sql`.

**`infra/cdk/src/arcula-stack.ts`** — the stack. `contextValue("DOMAIN")` gates
the custom domain; the apex and `www` are **separate** `DomainName` pairs that
each get their own regional endpoint — an HTTP-API custom domain serves only its
exact host, so pointing `www` at the apex target is the `403` the layout is built
to avoid.
