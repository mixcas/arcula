# @arcula/api

The Árcula backend: a Hono app that runs on Bun in development and on a Node 24
Lambda in production. It owns the resource API, Better Auth, the server-side
media pipeline, and — in production — serving the built SPA.

## Entry points

- `src/main.ts` — local dev: `Bun.serve({ port, fetch: app.fetch })` on `PORT`
  (default `8000`).
- `src/lambda.ts` — production: adapts an API Gateway HTTP API event (payload
  format 2.0) to a `Request` and back. Two details carry the weight: `Set-Cookie`
  travels in the response's top-level `cookies` array (not `multiValueHeaders`),
  and binary bodies are base64-encoded.
- `src/app.ts` — the Hono app: the `onError` error envelope, the canonical-host
  (`www` → configured origin) 308 redirect, CORS for the dev origin,
  `GET /api/health`, and the mounts (`/api/auth` → Better Auth; `/.well-known/*`
  → OAuth discovery; `/api/mcp` → the agent guard; `/api/v1` → the resource
  routes; then the SPA).
- `src/spa.ts` — serves the built app for every non-`/api`, non-`/.well-known`
  path (deep links included): the client build's files come from `WEB_DIST`
  (hashed assets are immutable, other statics short-lived), and every other
  page address is rendered by the lazily imported web server entry staged
  beside it (`web/server` next to `web/dist`), with the public reads done
  in-process, the session refreshed and the origin and asset URLs supplied by
  this host. A rendered page is `private, no-cache`; a render failure answers
  the brand error page. With no dist tree the middleware is inert (Vite is the
  app origin in dev).
- `src/mcp/` — the agent surface: `guard.ts` verifies the access token and the
  Connection's consent row, `server.ts` is the per-request MCP transport,
  `dispatcher.ts` runs a tool by name with a verified subject, `tool.ts`
  declares one, and `registry.ts` lists the tool groups under `tools/`
  (`catalogues`, `artworks`, `media` and `import`).

## Routes

`/api/auth/*` is Better Auth's own handler — its response shape is the one
`@better-auth/react` consumes, so it is not wrapped in the app envelope.

`/.well-known/*` is OAuth discovery, routed to the auth handler (the plugins
answer it from an `onRequest` hook). An unmatched path is a 404, never the SPA
shell.

`/api/mcp` is the MCP endpoint: Streamable HTTP, stateless, one JSON answer per
request. An unauthenticated call answers `401` with the RFC 9728
`resource_metadata` challenge; a call whose Connection was revoked answers `401`
too, before the transport reads the body.

`/api/v1/*` is the resource API, all under the error envelope:

| Method                     | Path                                                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET` / `PATCH`            | `/me`                                                                                                          |
| `GET`                      | `/connections/request` — the verified OAuth consent query                                                      |
| `GET`                      | `/connections` — the account's Connections and the MCP endpoint                                                |
| `DELETE`                   | `/connections/:connectionId` — Revoke one Connection                                                           |
| `GET`                      | `/media?key=&selection=` — the object proxy (re-checks visibility per request; `selection` is the photo scope) |
| `GET` / `POST`             | `/catalogues`                                                                                                  |
| `GET` / `PATCH` / `DELETE` | `/catalogues/:catalogueId`                                                                                     |
| `PUT`                      | `/catalogues/:catalogueId/pdf-settings`                                                                        |
| `GET` / `POST`             | `/catalogues/:catalogueId/selections`                                                                          |
| `GET` / `PATCH` / `DELETE` | `/catalogues/:catalogueId/selections/:selectionId`                                                             |
| `PUT`                      | `/catalogues/:catalogueId/selections/:selectionId/pdf-settings`                                                |
| `POST` / `PUT`             | `/catalogues/:catalogueId/selections/:selectionId/works`                                                       |
| `GET`                      | `/selections/:selectionId`                                                                                     |
| `GET`                      | `/selections/:selectionId/artworks`                                                                            |
| `GET`                      | `/selections/:selectionId/artworks/:artworkId`                                                                 |
| `POST`                     | `/selections/:selectionId/unlock`                                                                              |
| `POST`                     | `/catalogues/:catalogueId/unlock`                                                                              |
| `POST`                     | `/catalogues/:catalogueId/import/csv`                                                                          |
| `POST`                     | `/catalogues/:catalogueId/import/pdf` — create a PDF import job                                                |
| `GET`                      | `/catalogues/:catalogueId/import/pdf/active` — the caller's unfinished job, or `null`                          |
| `POST`                     | `/catalogues/:catalogueId/import/pdf/:jobId/presign` — batch-presign candidate uploads                         |
| `GET`                      | `/catalogues/:catalogueId/import/pdf/:jobId` — poll status, result and confirm progress                        |
| `POST`                     | `/catalogues/:catalogueId/import/pdf/:jobId/analyze` — transcript, quota, dispatch                             |
| `POST`                     | `/catalogues/:catalogueId/import/pdf/:jobId/retry` — failed chunks only, no quota                              |
| `POST`                     | `/catalogues/:catalogueId/import/pdf/:jobId/confirm` — reviewed rows, dispatch                                 |
| `DELETE`                   | `/catalogues/:catalogueId/import/pdf/:jobId` — discard and sweep the job's staging prefix                      |
| `GET`                      | `/catalogues/:catalogueId/deleted-artworks`                                                                    |
| `POST`                     | `/catalogues/:catalogueId/artworks/bulk-delete`                                                                |
| `POST`                     | `/catalogues/:catalogueId/artworks/bulk-restore`                                                               |
| `POST`                     | `/catalogues/:catalogueId/artworks/:artworkId/restore`                                                         |
| `POST`                     | `/catalogues/:catalogueId/maintenance/sweep`                                                                   |
| `GET` / `POST`             | `/catalogues/:catalogueId/artworks`                                                                            |
| `GET` / `PATCH`            | `/catalogues/:catalogueId/artworks/:artworkId`                                                                 |
| `POST`                     | `…/artworks/:artworkId/photos/stage` · `…/process`                                                             |
| `DELETE`                   | `…/artworks/:artworkId/photos/:entryId`                                                                        |
| `POST` / `DELETE`          | the same three under `/documents`                                                                              |

A save is one Postgres transaction: the field write, the per-entry S3 copy
(staged → final) and the row upserts, then the row deletes for dropped entries.
S3 copies cannot roll back with the rows, so a failed save may leave final
objects with no row — the accepted residual the staging lifecycle and the sweep
route exist to clean up.

## Agent access

The MCP endpoint is one stateless transport per request. `guard.ts` wraps it
with `requireMcpAuth` (JWT verification against `/api/auth/jwks`, audience
`${AUTH_BASE_URL origin}/api/mcp`) and then reads the `oauthConsent` row for the
token's `(sub, client_id)`: absent means the Connection was revoked and the
answer is a `401` JSON-RPC error carrying the same `resource_metadata`
challenge, so a client reconnects. That read is also where "last acted" comes
from — `oauthConsent.updatedAt` is touched at most once a minute.

A tool is a `defineTool` declaration in `src/mcp/tools/`, listed in
`registry.ts`. Its `call` receives the Zod-parsed arguments and the verified
user id, and throws the app's `ApiError`; `server.ts` answers it as an MCP error
result whose text is `code: message`. One success path is an image:
`get_artwork_photo` returns a neutral image result — bytes, a media type and a
caption — and the transport turns it into an image content block with the
caption beside it. No tool sees the access token, and no tool takes a Hono
`Context` — the user-id-taking cores in `authorize.ts` (`memberCatalogueFor`,
`memberArtworkFor`, `readableCatalogueFor`) are how a write asks the app's own
authorization question.

The media tools attach a photo to an existing Artwork by reference:
`start_photo_upload` reserves a presigned `PUT` with the shared 600-second lifetime,
`complete_photo_upload` validates the stored object, generates its Variants and
appends it last, and `add_photo_from_url` fetches one direct public `https:`
image through the guarded path and runs the same pipeline. `get_artwork_photo`
reads one Variant back as an image under `get_artwork`'s verdict. The
reservation and the read are unmetered; completion and the URL attach each
spend one write.

The consent screen is app-owned; `GET /api/v1/connections/request` verifies the
signed authorize query the provider redirected with (`verifyConsentQuery`
wrapping `verifyOAuthQueryParams` against the auth instance's secret) and
answers the client's public metadata, the signed redirect host and the exact
`oauth_query` to post back.

A Connection is the consent row the guard reads. `GET /api/v1/connections`
lists one row per client — duplicates collapse to the newest — with the MCP
endpoint from `mcpResource`; `DELETE /api/v1/connections/:connectionId` deletes
every consent row for the pair and revokes every live refresh token for it,
leaving the browser session and every other Connection untouched.

## Sharing

Sharing is built: the read and write sides, the member-readable access read,
the invitation loop — create, mail, preview, accept and decline — the owner's
administration of the offers (resend, revoke), access ending (removal and
leaving), ownership transfer and the invitee's in-app list. The settings page's
access card drives inviting, resending, revoking, removing, leaving and
transferring.
[ADR-0004](../../docs/adr/0004-collections-are-shared-by-membership.md) is the
accepted design for all of it.

Access is membership. `access.ts` answers the visitor and access questions as
pure functions over the catalogue, the viewer's membership and the row:
the owner (`catalogues.userId`) and every row of `catalogueCollaborators`
read every live work in the catalogue — drafts included — and a deleted work by
id, and its documents, at every status, never a visitor. A catalogue's
**Deleted** view lists the works carrying a deletion stamp, most recently
deleted first, and restores one or several; it is member-only, even on a public
catalogue. `authorize.ts` loads the catalogue and the viewer's membership row
for every read, and every write path asks the same membership question through
`requireMemberCatalogue` / `requireMemberArtwork`: a collaborator changes every
setting (public/private included), creates, edits, imports, bulk-deletes,
restores and sweeps exactly as the owner does, while a non-member gets `403`
and a missing catalogue `404`. Only deleting the catalogue and the
access-administration routes below stay owner-only. A save records
`artworks.userId` as the catalogue's owner, never the session user:
it is a mirror, not an authorization fact. `GET /catalogues` returns owned
and shared catalogues together, name-ordered, each row with `role`, the live
`artworkCount` (drafts included, soft-deleted works excluded) and `coverUrls` —
always an array of up to four authenticated media paths, newest Artwork first,
each the primary (`order = 0`) photo's `square_sm` Variant of a live Artwork,
with unusable candidates skipped so older works backfill — plus, on a shared
row, the owner's display name as `ownerName`. The public list, the single read
and the MCP summary keep their plain shape, and the dashboard's cap counter
counts owned live catalogues only.
Final media keys use the catalogue's fixed `mediaNamespaceId`, staging is per
uploader, and the proxy's staging branch admits the uploader whose prefix holds
the object while they are still a member of the catalogue.

The invitation loop is built: `POST /catalogues/:id/invitations` writes a
pending row and mails `CLIENT_ORIGIN/invite/:token`; the public
`GET /invitations/:token` previews it, and the invited account accepts or
declines with that token. The raw token is never stored — only its SHA-256
hash — and acceptance needs both the token and a session whose email matches.
`GET /catalogues/:id/access` is the access read: the caller's role, the owner
and the collaborators to every member, plus the pending invitations (expired
ones included) to the owner alone. Resend rotates the token, the expiry and the
issue time on the same pending row, once every 60 seconds; revoke records the
resolution. The invitee's `GET /me/invitations` lists the pending, unexpired
offers for their own address, each with the catalogue's name and the inviter's
display name — never a token and never the inviter's address — and the in-app
decline answers `not-found` for anything that is not their own live offer. Access ends in two
places: the owner's `DELETE /catalogues/:id/collaborators/:userId` (removal,
`409` when the target is not a collaborator or is the owner) and the
collaborator's `DELETE /catalogues/:id/collaborators/me` (leaving, `409` for
the owner — transfer first — and `403` for a non-member). Both delete the
membership row, so the account is a visitor on its next request, and discard
that account's staging prefix for the catalogue, best effort: a storage failure
does not fail the action, and the staging lifecycle is the backstop. Saved works
and their final objects are untouched. The owner hands the catalogue over with
`POST /catalogues/:id/transfer`: the target must already be a collaborator
(`409` otherwise), and one transaction moves `catalogues.userId`, mirrors
`artworks.userId`, removes the recipient's membership row and inserts the
previous owner's. The media namespace is fixed, so no object moves and every
existing URL keeps serving its bytes; the new owner is mailed a manage-page link
after the commit, and `emailSent: false` does not undo the transfer.

| Method   | Path                                                         |
| -------- | ------------------------------------------------------------ |
| `GET`    | `/catalogues/:catalogueId/access`                            |
| `POST`   | `/catalogues/:catalogueId/invitations`                       |
| `POST`   | `/catalogues/:catalogueId/invitations/:invitationId/resend`  |
| `DELETE` | `/catalogues/:catalogueId/invitations/:invitationId`         |
| `DELETE` | `/catalogues/:catalogueId/collaborators/:userId`             |
| `DELETE` | `/catalogues/:catalogueId/collaborators/me`                  |
| `POST`   | `/catalogues/:catalogueId/transfer`                          |
| `GET`    | `/invitations/:token`                                        |
| `POST`   | `/invitations/:token/accept` · `/invitations/:token/decline` |
| `GET`    | `/me/invitations`                                            |
| `POST`   | `/me/invitations/:invitationId/decline`                      |

A malformed email is `validation` (400); a state conflict is `conflict` (409); a
collaborator attempting an owner-only access change is `forbidden` (403); a
wrong-account acceptance is `forbidden` with the invited email in `details`; an
invalid, expired, revoked, consumed or unknown invitation token is one
`not-found`, and so is the in-app decline of anything that is not the caller's
own live offer. The SPA's landing page is `/invite/:token`; the API preview is
`GET /invitations/:token`.

## Protected catalogues

A **Protected** catalogue is a **Public** catalogue with a password: the
password is a second condition on the catalogue's gate, never a third
visibility state
([ADR-0005](../../docs/adr/0005-a-password-is-a-second-condition-on-a-public-collection.md)).
A **Private** catalogue stays shut to a grant holder exactly as it is to every
other visitor.

**The password write is the catalogue update.** `PATCH
/catalogues/:catalogueId` takes `password` with the three meanings the
settings form needs: a string sets or overwrites it (eight characters minimum,
deliberately not trimmed), `null` removes it, and an absent key leaves the
column alone — which is why taking a catalogue private and public again
returns it to Protected. The plaintext is hashed with `scrypt`, the cost
parameters encoded in the stored string, before the transaction; the settings
write and the deletion of **every** Access grant row for the catalogue then
commit in one transaction, so a password change can never leave a reader
holding a grant to the old password. A `null` write revokes too, though there
is nothing left to admit. The hash itself is never a wire field.

**Reading a Protected catalogue.** `isPasswordProtected` is on every
member-audience catalogue document — each signed-in `GET /catalogues` row,
`GET /catalogues/:catalogueId` for the owner or a collaborator, and the
`POST /catalogues` and `PATCH /catalogues/:catalogueId` responses — derived
from the hash's presence. A visitor's document does not carry the field at
all, not even `false`. The anonymous `GET /catalogues` omits a Protected
catalogue exactly as it omits a Private one, so a Protected catalogue is
reachable only by its direct link.
Membership bypasses the challenge; a non-member needs a valid Access grant. A
refused catalogue read is `403 password-required` with the catalogue's name
in `details.catalogueName`, which the public pages fold to the lock screen. A
refused work, artwork list or media object is not that challenge: the list
answers `403 forbidden` (as a Private catalogue does), and a single work or a
photo object answers `404` (a document is `403` to a non-member, whatever the
catalogue).

**Unlocking.** `POST /catalogues/:catalogueId/unlock` takes
`{ "password": "…" }` — any non-empty guess, not the eight-character rule,
because a short guess is a wrong password rather than a malformed request. A
right password answers `201` `{ "unlocked": true }` and sets the Access grant
cookie. A wrong one is `403 invalid-password`, deliberately distinct from the
uniform `not-found` an invitation token gets: the lock screen already named the
catalogue, so it can say "that is not it". A catalogue with no password, or a
Private one, has nothing to get past and answers `409 conflict`; an unknown
catalogue is `404`. The sequence behind the route — conflict, throttle claim,
password check, debt clear, mint and store — lives in `unlock.ts`, the shared
seam both protected documents use; the route keeps only the loader, the body
parse, the cookie and the `201`. A grant admits exactly what a visitor sees —
published, live works, and never a draft or a document.

**The Access grant.** The cookie is `arcula_grant_{catalogueId}`:
`HttpOnly`, `SameSite=Lax`, `Path=/api/v1`, `Max-Age=43200` (twelve hours), and
`Secure` in production. Its value is a 32-byte random token; the row stores
only its SHA-256 hash, with the same twelve-hour expiry, so the cookie lapses
when the row does. The cookie's name is its scope: each route reads only the
name for the catalogue it serves and looks the row up by catalogue id and
token hash, so the broad path does not admit one catalogue's grant to
another's reads. An expired or revoked grant lands the reader back on the lock
screen.

**The unlock throttle.** Guessing is counted in `catalogueUnlockAttempts`,
one row per address, catalogue and **fixed** ten-minute window, floored from
the attempt's own time. Ten failures spend the window and the eleventh attempt
is refused unread — before the password is checked — as `429
too-many-attempts` with `details.windowMinutes`. The refusal states the window
and not the time left in it, and sends no `Retry-After`. A right password
deletes every counter row for that address and catalogue, so a member who
mistyped carries no debt; the pair is the key, so one catalogue's throttle
cannot lock a shared address out of another's. The address is the gateway's
`sourceIp`, carried by the Lambda entry in `x-arcula-client-ip` and never read
from a forwarding header (`clientAddress.ts`).

## Selections

A **Selection** is a curated, ordered subset of one Catalogue's works with an
address and an audience of its own
([ADR-0015](../../docs/adr/0015-a-selection-is-a-second-gate-over-its-catalogue.md)).
Its member routes hang off the source Catalogue because membership of that
Catalogue is the write verdict; its public routes are flat, mirroring the
Catalogue's address space. It has no members and spends no tier allowance.

**The verdicts** are `selectionAccess.ts`'s pure functions. A member of the
source Catalogue — owner or collaborator — reads every Selection cut from it;
everyone else reads one exactly when it is public and either has no password or
holds a valid Access grant. The source Catalogue's visibility and password never
enter the answer; its deletion does, through the loader's join, and a deleted
source Catalogue answers not-found at every Selection address without stamping a
Selection row. Private and deleted are one not-found to a visitor, and the
single-work read folds every refusal into it; a Protected Selection's document
read is the one distinct refusal, `403 password-required` naming it in
`details.selectionName`.

**The works read is one rule for every audience.** Live works only, ordered by
`position, artworkId`, with no status filter: Drafts are included, which is the
feature. A work deleted in its Catalogue leaves the Selection and returns on
restore, because its `selection_works` row is kept. Append (`POST`) skips ids
already present and replace (`PUT`) states the whole list — the reorder and the
remove, empty included; both refuse an id that is not a live work of the source
Catalogue and renumber to `0..n-1`. Delete stamps the Selection and removes its
grants, touching no work, photo or the Catalogue.

**The grant and the throttle are its own.** `POST
/selections/:selectionId/unlock` runs the same shared sequence as the
Catalogue's (`unlock.ts`), with the Selection's own tables and cookie: `404`
when missing or deleted, `409` when not protected, a fixed ten-minute window
and ten failures keyed `(ip, selectionId, windowStart)`, and on success a
twelve-hour grant cookie `arcula_selection_grant_{id}` on `Path=/api/v1`. A
password write revokes the Selection's grants in the same transaction.

**Media.** A Selection's photo URLs carry `&selection={id}`, and the proxy asks
a second admission question when the Catalogue verdict refuses: a live, readable
Selection cut from the key's Catalogue, holding that live work. A scoped
response is `private, max-age=3600`, even where the Catalogue verdict alone
would have admitted the photo; documents ignore the scope and stay members-only.

**The public read** answers the Selection document plus `catalogueName`, `skin`,
`skinOptions`, `kind` and `artworkFields` — the presentation a Selection inherits
— and never the source Catalogue's id, slug or address, nor its password state.

## Modules

- `auth.ts` · `session.ts` · `access.ts` · `authorize.ts` — the Better Auth
  instance (Drizzle adapter), session resolution, the pure access verdicts, and
  the catalogue, membership and row checks the routes share.
- `cataloguePassword.ts` — the stored password's two facts: `hashPassword`
  (scrypt, with the cost encoded in the string) and `verifyPassword`. No
  plaintext is stored or logged, and a malformed hash is a failed check, not a
  `500`.
- `grants.ts` — the Access grant's pure facts for both gates: the 32-byte
  token, its SHA-256 hash, both cookie names (`arcula_grant_{id}` and
  `arcula_selection_grant_{id}`), the cookie path, the twelve-hour lifetime,
  and whether a row is still usable. No database and no Hono.
- `unlock.ts` — the shared unlock sequence: `unlockProtected` answers conflict,
  spends the throttle claim, checks the password, clears the debt and mints and
  stores the grant, in that order; `heldGrant` is the one "is this grant held?"
  lookup. A gate supplies an `UnlockScope` — its noun, its cookie name and its
  four table operations — so the sequence carries no table name and no gate
  conditional. Both scopes live here, the Catalogue's and the Selection's.
- `unlockThrottle.ts` — the throttle's policy: the fixed ten-minute window and
  the flooring that names the span an attempt belongs to.
- `clientAddress.ts` — the address the unlock throttle counts against, read
  from the gateway-written `x-arcula-client-ip` header and never from a
  client-supplied forwarding header.
- `artworkRead.ts` — the single read path for works, one and listed, with the
  access verdict applied over the rows it loads. It carries no HTTP type; the
  route owns the wire codes.
- `invitations.ts` — the invitation token algebra and the usability and
  resendability questions the routes ask of a row.

- `media/keys.ts` — the object-key algebra (final and staging) and its parser;
  the parser is what makes the proxy's per-request authorization work from the
  key alone. With sharing, final keys use the catalogue's fixed
  `mediaNamespaceId` and staging keys use the uploader's id.
- `media/pipeline.ts` — Sharp: one decode, EXIF orientation, WebP variants.
- `media/variants.ts` — the variant geometry; one table drives the encoder, the
  tests and the key algebra.
- `media/promote.ts` — staged → final at save.
- `media/populations.ts` — what differs between Photos and documents in one
  record: caps, accepted types, the entry table, the variant specs, the key
  shape and whether a non-image is admissible.
- `media/remoteImagePolicy.ts` — the pure SSRF policy for the URL attach:
  `https:` only, the address classes both families refuse, the redirect and
  content-type rules and the 25 MiB cap. It takes no socket and no config; the
  fetch injects the resolver so the local HTTPS fixture can use loopback.
- `media/remoteImageName.ts` — the display name a fetched URL gives when the
  caller names none: its last path segment, percent-decoded, or "untitled".
- `artworkMedia.ts` — the staged-media cores the routes and the agent's photo
  tools share: reservation (presign), process and discard as functions of a
  user id.
- `photoAppend.ts` — the agent's photo reservation, completion and append core:
  the ten-photo cap, the retry no-op, the global entry-id rule and the sequence
  writer.
- `artworkPhotoRead.ts` — the vision-read core: the artwork read's verdict, the
  first photo or a named entry, the `large` → `medium` → `square_lg` ladder, the
  caption and the bytes.
- `remoteImage.ts` — the guarded remote-image fetch and the URL attach core:
  one resolution with every answer checked, a pinned connection, at most three
  re-validated redirects, a byte cap and a ten-second deadline.
- `storage.ts` — the single S3 client. `S3_ENDPOINT` is required (it refuses to
  fall through to AWS's default); credentials come from `S3_ACCESS_KEY`/
  `S3_SECRET_KEY` in dev and the Lambda's IAM role in production.
- `db.ts` — postgres.js + Drizzle over `@arcula/db`.
- `email/provider.ts` — SMTP locally, Resend in production; the invitation and
  transfer mails go through it, with `emailSent: false` on a provider failure.
- `serialize.ts` — the exact wire shape of the `GET` responses.
- `errors.ts` · `http.ts` · `env.ts` — the error envelope, body parsing +
  transactions, and the parsed environment.
- `responsePolicy.ts` — the environment-derived response decisions as pure
  functions: the canonical-host redirect, the health body, and the noindex
  flag. `env.ts` reads their inputs once at import; the app hands them in, so
  no environment's hostname or commit is written into the source.

## Development

From the repo root: `bun run dev` brings up the local stack and the API on
`8000`. `bun run db:migrate` / `db:reset` / `db:seed` / `db:studio` drive Drizzle
against the local Postgres. `bun run test:api` runs the integration suite against
the real local stack (Postgres, SeaweedFS, Mailpit).
