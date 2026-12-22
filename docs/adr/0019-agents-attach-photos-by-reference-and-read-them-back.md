# Agents attach artwork photos by reference and read them back

**Status**: accepted

An agent working through a **Connection** could find a work, create one, change
its fields and import a batch of them, but it could not attach a photo. Photos
are part of what makes a **Catalogue** useful, so every agent-assisted record
stopped where the picture should go in: the person left the conversation, opened
the app and uploaded it there.

The reverse gap was smaller but real. The agent could read a work's photo URLs,
but those URLs are served to the person's browser session. For a **Draft**, a
**Private** Catalogue or a **Protected** Catalogue the agent could not use them,
so it could not check what it had attached. A malformed image, the wrong work or
a thumbnail that still decoded as an image all passed the agent by.

The decision is to close both gaps with four tools on the existing Connection:
attach a photo **by reference**, never by value, and read one photo back as an
image under the same verdict as the work.

This is the agent-photo decision record. The ticket called it "ADR-0018", but
the 25 MiB upload-ceiling record took that number first, so this one is 0019.

## Decision

**The bytes never ride a tool call.** The synchronous Lambda's invocation
payload is capped at 6 MB ([ADR-0012](0012-media-uploads-go-direct-to-storage.md)),
and a 25 MiB photo is roughly 33 MB once base64 inflates it. An argument or a
result carrying image bytes is therefore not merely expensive: it cannot work
at the cap the product documents. The app already solved the same problem by
putting storage between the client and the API, and the agent surface reuses
that road. A tool call carries an id, a declaration or a URL — never pixels.

**The reservation road keeps the app's direct-to-storage hop.**
`start_photo_upload` reserves one photo entry against an existing **Artwork**:
it checks membership, the work not being Deleted and the ten-photo cap, admits
a declared content type and size, mints the entry id server-side and answers a
presigned `PUT` target with the shared ten-minute (600-second) lifetime. Only
`content-type` is
signed, so the agent has one header to send. The agent `PUT`s the bytes
straight to storage, then calls `complete_photo_upload`, which lists the
caller's staged original, judges the **stored** type and length rather than the
declaration, decodes the image, generates the Variants and appends the entry as
the work's last photo. The answer is the work as it now reads. A retry on the
same work is a no-op, an entry id already attached to another work is refused,
and a Deleted work answers `not-found`. The reservation writes no row and is
unmetered; completion spends one write.

**The URL road attaches an image that is already online.**
`add_photo_from_url` does the same in one call when the image is at a public
`https:` address. It accepts exactly one URL, requires a direct JPEG, PNG or
WebP image — an HTML page or a preview image is refused, never scraped — and
fetches through a guarded path that is the only place the API reads an address
a caller named. The bytes then take the same staged-original → process → append
pipeline as a reserved upload, so the pixel ceiling, the Variants and the
sequence writer are not restated. The display name defaults to the URL's last
path segment and can be overridden. It spends one write. The URL road is
deliberately not deduplicated: a retried `add_photo_from_url` mints a new
entry, because the specified retry no-op is the completion's entry-id rule and
a provenance or content-hash column is out of scope.

**The vision read returns one Variant as an image.** `get_artwork_photo` loads
the work through the same read module and verdict as `get_artwork`: a Deleted
work, a Draft seen by a non-member and a Private Catalogue are one uniform
`not-found`. It takes an optional entry id and defaults to the first photo by
order. It answers the `large` Variant, falling back to `medium` and then
`square_lg`, and never the original; one photo per call keeps the response
under the function's cap. The caption names the photo, the work's title and
artist, the chosen dimensions and the work's photo count, so the agent knows
what it sees and whether more exist. The read is unmetered, like every read.

**The vision read is a deliberate widening of what a Connection can take
away.** Until this record an agent could see photo URLs it could not use; now it
can pull the pixels of a **Private** work through the account's own membership.
The consent screen's read label names photos, so the person sees the new data
flow before approving the Connection. The Connection stays named, listed and
revocable, and membership remains the write verdict: a non-member's attach is
refused exactly as a non-member's save is. This is why the read is part of the
same decision rather than a follow-up.

**The SSRF posture is narrow by construction.** The URL road accepts `https:`
only. It resolves the host once and classifies **every** answer in both
families: loopback, private, link-local, multicast, unspecified and the other
non-global ranges are refused. The connection is pinned to the validated
address, with the URL's hostname kept for TLS, so a second resolution cannot
slip past the verdict. At most three redirects are followed, each one
re-resolved and re-classified; `Location` is never followed blindly. The body
is streamed under the shared 25 MiB photo cap, the whole operation has a
ten-second deadline, and the pipeline refuses a decoded image above 50 MP on
every path. The accepted content type is the photo allowlist, and the image must
decode. The policy module is pure and takes the resolver as an injected
function, so the local HTTPS fixture can be served from loopback while
production's verdict stays the real one.

**The 50 MP ceiling is this record's, not ADR-0018's.**
[ADR-0018](0018-one-upload-ceiling-covers-both-media-populations.md) declined
an explicit megapixel ceiling for its 25 MiB change, relying on Sharp's default
decode limit. The agent media work needs a smaller, named bound: a 25 MiB file
can decode far past what a synchronous function should allocate, and an agent
can point the URL road at a file it did not choose. The pipeline therefore
refuses a decoded image above 50 MP on every path — web upload, completion and
the URL fetch — as a `validation` refusal naming the file. That supersedes
ADR-0018's deferred alternative; its byte ceiling and ten-minute target stand.

**Nothing else moves.** There is no remove, reorder or discard tool in this
release, so the agent's media surface stays non-destructive; discard remains
the app's route. `create_artwork` stays field-only, photos attach to an existing
work, and documents stay in the app. There is no schema change, no migration
and no CDK change: the feature uses the existing photo and Variant rows, the
object-key algebra, the per-uploader staging prefix and the seven-day staging
lifecycle. No provenance column is added, so the source URL of a fetched image
is not stored.

## Considered Options

- **Inline base64 image arguments.** Rejected. A 25 MiB photo is roughly 33 MB
  base64, over the synchronous Lambda's 6 MB payload before any JSON envelope;
  a tool that refuses the photo size the product documents is not a tool. The
  direct-to-storage and URL roads both keep the bytes outside the invocation.
- **A tool that fetches an HTML page and extracts its preview image.**
  Rejected. Scraping turns a photo tool into a parser for arbitrary markup, and
  the preview is the page's choice, not the member's. The URL must name a
  direct image.
- **Plain `http:` sources.** Rejected. The guarded fetch exists to keep the
  endpoint from reaching the network it runs in, and an unencrypted scheme adds
  tampering and downgrade without widening the useful set. An `https:` check
  alone is not enough either — `https://127.0.0.1/…` passes it — which is why
  the address verdict is separate from the scheme.
- **A browser-mediated upload page or elicitation URL for a local file.**
  Deferred. It would help a client that can neither make an outbound `PUT` nor
  host a URL, but it adds a browser hop and a second upload surface. The app
  remains the fallback, and the URL road covers an image that is already online.
- **Following redirects with the runtime's default policy.** Rejected. A
  safe-looking address could bounce to a private one; every hop is re-checked
  instead.
- **A provenance column for a fetched image's source.** Rejected for this
  release. It is a schema change the feature does not need, and the record of
  where an agent found an image is not yet a product question.
- **A discard, remove or reorder tool.** Rejected. The media surface is
  intentionally additive for now, and the app owns the destructive operations.
- **More than one photo per call.** Rejected. The image result has to stay under
  the function's response cap and a single photo keeps the caption honest.

## Consequences

- **A Connection can take more away.** The consent label says photos, the
  Connection is revocable immediately through the guard's consent read, and
  membership still decides whether a write is allowed. The privacy consequence
  is the price of letting an agent verify what it attached.
- **The local-file limitation remains honest.** A file on a laptop, from a
  client that cannot make an outbound upload and has no URL to offer, still
  belongs in the app. The URL road covers an image that is already online, not
  one on disk.
- **The tool layer and the routes share one pipeline.** The stage, process and
  discard cores take a user id; the reservation, completion and URL attach call
  the same media cores the routes do; and the append core is the one place the
  ten-photo cap, the global entry-id rule and the post-commit deletes are
  written. A second implementation in a tool would be the drift this record
  exists to prevent.
- **The SSRF guard is new surface to maintain.** There was no address
  classifier or pinned fetch in the tree before it. The pure policy suite and
  the local HTTPS fixture are the regression net; production never sees the
  test resolver.
- **Metering does not grow a bucket.** The reservation and the vision read are
  unmetered; completion and the URL attach spend the existing write window.
- **The staging lifecycle is the backstop.** An abandoned reservation is swept
  by the existing seven-day rule; a failed save may still leave a final object
  with no row, the accepted orphan residual [ADR-0012](0012-media-uploads-go-direct-to-storage.md)
  already records.
- **The earlier deferral is superseded.** [ADR-0014](0014-agents-reach-arcula-through-a-hosted-mcp-server.md)
  deferred media tools because a tool that can only complete on a client able
  to `PUT` would dead-end on another client. The URL road is the answer to that
  objection, and the reservation covers the clients that can upload.

**Amended by [ADR-0022](0022-raise-the-decoded-pixel-ceiling-to-64-mp.md):** the
decoded-pixel ceiling is now 64 MP (64,000,000 pixels), not 50 MP, on every
path. Every "50 MP" above records the state this decision was made in. The
SSRF guard, the URL road, the photo tools and the rest of this record stand.

**Amended by [ADR-0023](0023-raise-the-shared-upload-ceiling-to-35-mib.md):** the
shared photo byte ceiling is now 35 MiB (36,700,160 bytes), not 25 MiB. Every
"25 MiB" above records the state this decision was made in. The rest of this
record stands.
