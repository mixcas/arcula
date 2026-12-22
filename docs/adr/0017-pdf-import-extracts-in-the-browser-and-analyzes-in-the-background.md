# PDF import extracts in the browser and runs analysis and promotion in the background

**Status**: accepted

A collector, an artist or a gallery often arrives at Árcula with an existing
PDF — an exhibition catalogue, an inventory packet or an appraisal dossier —
that already carries artwork details and photographs across dozens of pages.
Real files from prospective members reach **73 pages and 240 MB**, so the
feature's ceiling is **150 pages and 350 MB**: fourteen times the 25 MB
**Artwork document** cap ([ADR-0012](0012-media-uploads-go-direct-to-storage.md))
and beyond what a 3008 MB Lambda behind a 29-second API Gateway integration can
upload, parse and rasterise on the request path.

The decision is to split **PDF import** ([GLOSSARY](../../GLOSSARY.md)) across
the browser and an asynchronous background job on the same Lambda: the browser
reads the **source PDF** locally, extracts text and **candidate photos**, and
uploads only those small derivatives to staging; the worker chunks the model
calls to OpenRouter, links candidates deterministically, and — only after the
member reviews and confirms — runs Sharp and promotes the kept photos into the
Catalogue.

## Decision

**The source PDF stays in the browser.** A lazy-loaded `pdf.js` worker reads the
selected `.pdf` locally page by page. It never uploads the 350 MB file to S3
and never attaches it as an **Artwork document**. From each page it produces:

- positioned text items grouped into reading-order lines with table column
  separators, running headers stripped and `--- page N ---` markers;
- when a page carries no usable text layer (a scan or a photographed sheet), a
  rendered page image uploaded solely so the model can read the text on that
  page — never auto-attached as a candidate photo, though a member may move
  that page render into a row by hand in Review;
- embedded image XObjects, filtered (`< 160 px` short side dropped, exact
  content hashes deduplicated, full-page images flagged so they are never
  auto-assigned, capped at 300 candidates per import), encoded in the browser as
  JPEG at quality 95 (or WebP/PNG when alpha transparency is present) within
  `MAX_IMAGE_BYTES` (then 10 MB; 25 MiB from
  [ADR-0018](0018-one-upload-ceiling-covers-both-media-populations.md), 35 MiB
  since [ADR-0023](0023-raise-the-shared-upload-ceiling-to-35-mib.md)), plus a
  small `square_sm` preview for the review screen.

**Pixels come from the PDF, never from the model; review is the authority.** The
model (`OPENROUTER_MODEL` via OpenRouter) receives 20-page chunks with a
one-page overlap and one fixed 14-field prompt (`IMPORTABLE_KEYS` plus
`sourcePages`, 1-based PDF order). It emits text only and never describes or
invents images. Overlapping rows merge on normalised `title + artistName` (kept
separate and flagged when ambiguous). Candidate photos are anchored to rows
deterministically from `sourcePages`, title/artist text coordinates and
caption-to-image proximity on multi-work pages: only unambiguous matches are
auto-assigned, and every remaining candidate lands in an unassigned-photos tray for
the member to move, reorder or ignore.

**Candidates stage under the job id, and Sharp waits for Confirm.** Every
candidate photo is staged under `staging/{uploaderId}/{catalogueId}/{jobId}/`
rather than under a pre-minted artwork id. Reassigning a candidate from one row
to another across a 150-work table is therefore a pure state change with no S3
copy and no re-upload, and discarded logos cost zero Sharp encodes. At Confirm,
the worker reads only the kept staged originals, decodes and measures them
authoritatively with Sharp (never trusting the browser's review preview), writes
the six WebP **Variants**, and promotes them to each minted artwork's final
keys. `promoteEntry` (`apps/api/src/media/promote.ts`) splits `stagedArtworkId`
(the `jobId` prefix) from `artworkId` (the destination work), defaulting the
former to the latter so the single-artwork save is unchanged.

**Both analysis and confirmation run off the request path.** API Gateway's HTTP
integration hard-caps requests at 29 seconds (`infra/cdk/src/arcula-stack.ts`),
while the Lambda has 300 seconds. Starting an analysis and confirming a
reviewed import both persist state on a `pdf_imports` row, self-invoke
`apps/api/src/lambda.ts` asynchronously (`InvocationType: "Event"`), and answer
immediately; the SPA polls the job row for chunk and promotion progress. Partial
chunk failures still reach Review with a banner naming the unread page ranges
and a targeted retry for those chunks alone.

**Isolation is per uploader, and confirmed imports land Published.** Staged
objects are readable only by their uploader (`apps/api/src/routes/media.ts`), so
an unconfirmed PDF import belongs to the member who started it: concurrency is
capped at one active job per `(account, Catalogue)` — one collaborator's paused
review never blocks another — alongside a soft 20-analyses-per-day per-account
cap. `POST …/maintenance/sweep` (`apps/api/src/routes/catalogues.ts`) spares
staged objects belonging to live `pdf_imports` jobs. Because the member reviews
and edits the rows and photos before confirming, confirmed works land
**Published** (`IMPORTED_WORK_STATUS`), matching CSV import while keeping
unreviewed agent imports on **Draft**.

## Considered Options

- **Parse the PDF on the server (`unpdf` or `pdfium` in Lambda, or a 10 GB
  worker / Fargate task with S3 multipart upload).** Rejected. At 30 pages a
  server-side `unpdf` pass is tidy, which was our initial sketch; at 350 MB it
  uploads the file twice (browser → S3 → worker), needs multipart plumbing for a
  file the product discards anyway, and risks OOM decoding 150 high-resolution
  pages inside 3008 MB — or adds a second compute runtime to a one-Lambda stack.
  The browser already holds the file.
- **Synchronous HTTP routes for analysis or confirm.** Rejected. Either step on
  a multi-dozen-page catalogue breaches the 29-second API Gateway ceiling.
- **Run Sharp's 6-variant pipeline on every candidate before review.** Rejected.
  Encoding 1,800 WebP variants upfront spends minutes and storage on gallery
  logos, colophons and rejected images before the member has seen a row.
- **Stage candidates under pre-minted artwork ids.** Rejected. Moving a photo
  between two rows in review would require copying staged S3 objects or
  re-uploading from the browser.
- **A second vision pass to assign candidate thumbnails to rows.** Rejected for
  now. Page numbers and caption proximity cover clean layouts for free, and the
  review tray handles ambiguous grids without another model round trip.
- **Offer rendered page scans as artwork photos on scanned PDFs.** Rejected. A
  page scan includes margins, typography and paper; silently promoting it as an
  **Artwork photo** degrades the Catalogue. Scanned pages feed text extraction
  only and are never auto-attached; a member may still move one page render
  into a row by hand.
- **Tailor the extraction prompt to each Catalogue's enabled Artwork fields.**
  Rejected. One fixed 14-field prompt is testable and predictable; disabled
  fields are stripped after extraction with a summary notice, matching CSV
  import and [ADR-0016](0016-artwork-field-defaults-start-minimal.md).
- **SQS and a dead-letter queue instead of async self-invocation.** Deferred.
  `pdf_imports` already holds durable per-chunk state and targeted retry; SQS
  remains a clean drop-in transport if job volume warrants queue visibility.

## Consequences

- **Schema.** One additive migration (`0015_pdf_imports`) ships alone ahead of
  the code that reads it ([AGENTS.md](../../AGENTS.md)).
- **SPA bundle.** `pdfjs-dist` and its Web Worker load behind dynamic `import()`
  on the PDF import route only, keeping the main bundle and public Catalogue
  pages untouched (the same rule `@react-pdf/renderer` follows in
  [docs/specs/pdf-export.md](../specs/pdf-export.md)).
- **Source PDF viewer across refreshes.** Because the source PDF is never
  uploaded, "View source PDF" uses a local `URL.createObjectURL` handle in the
  current tab; resuming a job after a page refresh preserves every row and
  staged candidate photo, and prompts the member to re-select the local file
  only if they open the source viewer.
- **Infrastructure and secrets.** `ArculaStack` grants `ApiFunction`
  `lambda:InvokeFunction` on itself and wires `OPENROUTER_API_KEY` and
  `OPENROUTER_MODEL` through the deploy scripts and GitHub Environments, never
  under a `VITE_` prefix.
