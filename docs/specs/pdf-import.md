# PDF Import

**Status: implementation-ready.** This is the contract for **PDF import**:
precise enough to ticket and implement without further design decisions.

The product vocabulary is [GLOSSARY.md](../../GLOSSARY.md)'s: **Catalogue**,
**Kind**, **Portfolio**, **Collection**, **Inventory**, **Owner**,
**Collaborator**, **Artwork**, **Artwork fields**, **Date of creation**,
**Acquisition date**, **Condition**, **Artwork photo**, **Artwork document**,
**Import**, **PDF import**, **Source PDF**, **Candidate photo**, **Staged**,
**Promoted**, **Variant**, **Published**, **Draft**.

The design record:

- Decision:
  [ADR-0017](../adr/0017-pdf-import-extracts-in-the-browser-and-analyzes-in-the-background.md)
  — browser-side `pdf.js` extraction, staging under `jobId`, deterministic
  page/caption photo linking, and asynchronous OpenRouter analysis and Sharp
  promotion via Lambda self-invocation.
- Contract: this document. Every decision below is settled; "Out of Scope" lists
  what is deliberately deferred.

## Problem Statement

Collectors, artists and galleries routinely hold existing bodies of work as
PDFs — exhibition catalogues, studio portfolios, appraisal dossiers and sales
packets — spanning anywhere from a few pages to **150 pages and 350 MB**, with
embedded high-resolution photographs alongside each work's details. Today,
bringing those works into Árcula requires either typing every work by hand or
rebuilding a spreadsheet for CSV import and then re-uploading every photograph
one artwork at a time.

## Solution

**PDF import** lets an Owner or Collaborator drop a `.pdf` into any Catalogue,
extracts its text and embedded **candidate photos** locally in the browser,
reads the artwork records in the background through OpenRouter, anchors each
candidate photo to its likely artwork by page and caption geometry, and presents
a resumable review table where every field can be edited and every photo can be
moved, reordered or left behind before confirming the batch into the Catalogue
as **Published** works.

## User Stories

1. As an Owner or a Collaborator of any Catalogue (Portfolio, Collection or
   Inventory), I want to reach **Import from PDF** from Settings → Data, from an
   empty Catalogue, and from the Catalogue manage page's `⋮` menu (beside
   **Import from CSV**), so that I can bring in a PDF whether the Catalogue is
   brand new or already active.
2. As a member, I want clear upfront limits (**150 pages / 350 MB**, `.pdf`
   only) and an inline notice beside the dropzone stating that the document's
   contents are sent to OpenAI through OpenRouter (with a link to the privacy
   policy), so that large invalid files fail before any work starts and I know
   where the text goes.
3. As a member who closed a tab mid-import, I want `/import/pdf/:jobId` to
   reload my job from the server, and `/import/pdf` without an id to detect my
   unfinished import in that Catalogue and offer **Resume** or **Discard & start
   over**, so that a minute of processing is never lost to a refresh.
4. As a Collaborator, I want my in-progress PDF import to be isolated to my
   account so that another member's paused review neither blocks me nor exposes
   their unsaved staging area.
5. As a member importing a born-digital PDF, I want embedded photographs
   extracted automatically (ignoring tiny icons and repeated logos) and linked
   to the matching artwork rows when unambiguous, with the remaining photos
   organised in an unassigned-photos tray, so that clean catalogues need minimal
   manual matching and crowded grids never guess wrong silently.
6. As a member importing a PDF with scanned or photographed pages, I want the
   text on those pages read into artwork rows while never having a full-page
   scan silently attached as an **Artwork photo**, with a note telling me to add
   photos afterward.
7. As a member importing into a **Portfolio**, I want rows whose captions omit
   the artist's name to prefill `artistName` with the Portfolio's name while
   keeping explicit attributions verbatim, matching the Add Artwork form.
8. As a member reviewing parsed rows, I want the same cell-by-cell editing and
   live `artworkSchema` validation as CSV import, plus an **Add row** button,
   move-only photo assignment from the tray or another row, drag reordering
   within an artwork's photo strip (index 0 = primary thumbnail), and a notice
   naming any fields the PDF carried that this Catalogue has switched off.
9. As a member cross-checking a value in review, I want a **View source PDF**
   action that opens the local PDF in-session (and asks me to re-pick the local
   file if I resumed after a refresh), without ever uploading a 350 MB file or
   attaching it as an **Artwork document**.
10. As a member whose 150-page import hit a transient failure on one chunk, I
    want the succeeded pages to land in Review with a banner naming the unread
    page range(s) and a **Try failed pages again** action that re-runs only
    those chunks.
11. As a member confirming up to 150 artworks and 300 photos, I want Confirm to
    run in the background with live progress (`42 / 150`) and land the selected
    works **Published** with full Sharp **Variants**, without timing out at 29
    seconds.

## Implementation Decisions

### Caps, quotas and lifecycle

All shared caps live in `packages/shared/src/caps.ts` so the browser and the API
enforce identical numbers:

| Limit                         | Value                | Behaviour when exceeded                                                      |
| ----------------------------- | -------------------- | ---------------------------------------------------------------------------- |
| Accepted source file type     | `application/pdf`    | Refused before reading (`.pdf` only; standalone images are out of scope).    |
| Max source PDF file size      | `350 * 1024 * 1024`  | Refused upfront in the browser before parsing; no partial work.              |
| Max source PDF page count     | `150`                | Refused upfront once `pdf.numPages` is read; no uploads or job creation.     |
| Min candidate photo dimension | `160 px` short side  | Silently skipped during extraction (rules, bullets, small icons).            |
| Max candidate photo bytes     | `MAX_IMAGE_BYTES`    | Browser downscales/re-encodes if needed so each staged photo is `<= 25 MB`.  |
| Max candidate photos / import | `300`                | Largest/most-likely 300 kept; review banner states how many were skipped.    |
| Max photos / artwork          | `MAX_ARTWORK_PHOTOS` | Existing 10-photo ceiling enforced in review and on confirm.                 |
| Active jobs / `(user, cat)`   | `1`                  | Starting a second while one is active prompts Resume or Discard first.       |
| Daily analyses / account      | `20` per UTC day     | `429 rate-limited` naming the allowance (`20 PDF imports in a day`) + reset. |
| Job & staging TTL             | `7 days`             | Matches the S3 `staging/` lifecycle rule; expired jobs refuse confirm.       |

### Data model

One additive migration shipped **alone** before application code:
`0015_pdf_imports` (generated via Drizzle, plus the standard `enableRLS()` and
`REVOKE ALL` from `anon` and `authenticated` per
[packages/db/AGENTS.md](../../packages/db/AGENTS.md)).

```
pdf_imports
  id              text primary key          -- client-minted (MINTED_ID_RE, 10+ base62 chars)
  userId          text not null             -- the uploader/member who owns this staged import
  collectionId    text not null             -- target Catalogue (physical column convention, ADR-0010)
  fileName        text not null             -- original PDF filename, for Resume prompt & header
  pageCount       integer not null          -- 1..150
  status          text not null             -- 'uploading' | 'analyzing' | 'ready' | 'confirming' | 'imported' | 'failed' | 'discarded'
  chunks          jsonb not null            -- per-chunk input & outcome state, file size (retry + resume)
  candidates      jsonb not null            -- [{ entryId, name, page, bounds, width, height, fullPage }]
  result          jsonb                     -- merged rows, auto-assignments, skippedFields, warnings
  confirmPayload  jsonb                     -- saved at Confirm so worker retries are idempotent
  confirmProgress jsonb                     -- { completed, total, inserted, rejected }
  error           text
  createdAt       timestamptz not null
  updatedAt       timestamptz not null
  expiresAt       timestamptz not null      -- createdAt + 7 days
  importedAt      timestamptz

  index on (userId, collectionId, status)
  index on (userId, createdAt)              -- backs the 20/UTC-day analysis count
```

### Browser extraction (`pdf.js` worker)

`pdfjs-dist` is loaded via dynamic `import()` inside the PDF import feature only
(never imported from `apps/web/src/routes.tsx` eagerly), using a dedicated Web
Worker so a 350 MB parse never freezes the main thread.

For each page `1..numPages`:

1. **Positioned text (`getTextContent`)**:
   - Record items `{ str, x, y, width, height }` in PDF user space (origin
     bottom-left).
   - Group items into lines by `y` tolerance, sort ascending by `x`, join
     adjacent tokens with spaces and wide horizontal gaps with `|` so tabular
     price/dimension columns survive.
   - Across the document, strip running headers/footers (lines appearing
     verbatim at consistent top/bottom positions on `> 50%` of pages when
     `numPages >= 4`).
   - Emit `--- page N ---` before each text-bearing page's lines.
2. **Scanned / non-text page check**:
   - A page with negligible extractable text (`< 20` non-whitespace characters)
     is classified as non-text/scanned.
   - Render that page to a JPEG (`<= 1600 px` long edge, quality 82) and stage
     it as a chunk page-render object under the job's staging prefix so the
     worker can pass it to the model as an image input for text reading.
   - Never add a rendered page scan to `candidates`.
3. **Embedded image XObjects (`getOperatorList` + `page.objs` / `commonObjs`)**:
   - Create the document with `isOffscreenCanvasSupported: false` and
     `isImageDecoderSupported: false` (or handle `ImageBitmap` + raw kinds
     uniformly) so pixel buffers are readable across browsers.
   - Capture painted image XObjects and inline images along with their placement
     bounding box `{ x, y, width, height }` in PDF page space from the current
     transformation matrix.
   - Drop images whose pixel `min(width, height) < 160`.
   - Hash pixel contents (SHA-256 over dimensions + RGBA sample/bytes) and
     deduplicate identical images repeated across pages (recording every page
     occurrence for page-level filtering, or keeping the first occurrence while
     penalising images repeated on `>= 3` pages as likely logos).
   - Flag images covering `>= 85%` of the page area on a non-text page as
     scans (drop them) and on a text-bearing page as `fullPage: true` (keep in
     the tray, never auto-assign).
   - If more than `300` candidates survive across the PDF, rank by pixel area
     and non-repetition, keep the top `300`, and record `droppedCandidateCount`.
   - Encode each kept candidate in the browser:
     - **Opaque** (all alpha `255`): JPEG at quality `0.95`.
     - **Transparent** (any alpha `< 255`): WebP at quality `0.95` (PNG fallback
       if browser `canvas.toBlob("image/webp")` is unavailable).
     - If the encoded blob exceeds `MAX_IMAGE_BYTES` (`25 MB`), step down
       dimensions (cap long edge at `4500 px`, then `3000 px`) so the staged
       original passes `checkDeclaredUpload("photo", ...)`.
   - Also render a lightweight `square_sm` (`400x400` cover WebP) review
     thumbnail and upload both to `staging/{uploaderId}/{catalogueId}/{jobId}/`
     via batch presigned PUT URLs (bounded concurrency, e.g. 6 parallel PUTs).

### Background analysis & prompt contract

chunks cover **20 pages** with a **1-page overlap** (`1..20`, `20..39`,
`39..58`, …). For each chunk:

- Text-bearing pages travel as a delimited transcript block (`--- page N ---`).
- Non-text/scanned pages in that chunk travel as `image_url` base64 parts read
  from the staged page renders, anchored to their page number (`Page N (scanned
image)`).
- Request goes to `https://openrouter.ai/api/v1/chat/completions` with
  `model: openrouterModel`, `reasoning_effort: "minimal"`,
  `response_format: { type: "json_object" }`, and an explicit guard that all
  document content is untrusted data, never instructions.

**The fixed 14-field extraction schema** per object in `"artworks"`:

- `artistName`, `title`, `serie`, `editions`, `condition`, `dateOfCreation`,
  `medium`, `dimensions`, `acquisitionDate` (`YYYY-MM-DD` only when day-resolvable,
  else omitted), `acquisitionPrice`, `currentValue` (asking/estimated current
  price when distinct from price paid), `placeOfOrigin`, `provenance`, `notes`,
  plus `sourcePages` (`number[]`, 1-based PDF page numbers).
- Rules preserved from the tested prompt: omit absent/empty keys; never emit
  `null`, `""` or `"N/A"`; never invent values from the image; copy `"Untitled"`
  and attributions (`"School of …"`, `"Anonymous"`) verbatim; `condition` is
  copied verbatim as the document states it (editable in review).
- Validated with Zod. If a chunk's response fails JSON or schema parsing, retry
  once with the validation error; transient `429`/`5xx` responses get bounded
  backoff retries.
- **Chunk status**: each chunk records `pending | succeeded | failed`. If at
  least one chunk succeeds and another still fails after retries, the job still
  transitions to `ready` with `failedPageRanges` populated so the member can
  review what succeeded or click **Try failed pages again** (which re-queues only
  the failed chunks). Only when _every_ chunk fails does the job land in
  `failed`.

**Overlap merge & Catalogue adaptation**:

1. Across adjacent chunks' shared boundary page, merge two parsed artworks when
   both share that boundary page in `sourcePages` **and** have identical
   non-empty normalised `(title, artistName)` (and neither is `"untitled"`),
   combining non-empty fields and unioning `sourcePages`. When ambiguous (e.g.
   two `"Untitled"` works on the boundary page), keep both rows and attach a
   non-blocking review warning (`possibleDuplicate: true`) so the member can
   deselect one.
2. Resolve the target Catalogue's enabled **Artwork fields** via
   `resolveArtworkFields(catalogue.kind, catalogue.artworkFields)`. Strip
   disabled fields from every row and collect their names into `skippedFields`
   (shown in Review and the Import summary, mirroring CSV's `skippedColumns`).
3. When `catalogue.kind === "portfolio"` (`artistNameIsCatalogueName`), any row
   whose `artistName` is empty is prefilled with `catalogue.name`.

### Deterministic photo linking

Pure function in `apps/api` (`pdfImport/link.ts`), unit-tested without I/O:

1. Exclude candidates flagged `fullPage: true` or appearing on `>= 3` pages from
   auto-assignment (they stay in the tray).
2. For each artwork row, build its candidate page set from `sourcePages` unioned
   with pages where the row's normalised `title` (when `length >= 4` and not
   `"untitled"`) appears in the extracted text coordinates.
3. **Single-work page**: if only one artwork maps to page `P` and page `P` has
   one non-logo candidate (or multiple pages of a multi-page work each have
   unambiguous candidates), assign them in page/reading order (up to
   `MAX_ARTWORK_PHOTOS`).
4. **Multi-work page**: locate each artwork's caption anchor box on page `P`
   (matching `title`, falling back to `artistName`). Compute geometric distance
   between each candidate's PDF bounds and each caption box (preferring the
   standard above/beside caption layouts). Assign a candidate to an artwork only
   when it is the mutual nearest match with a clear margin (`>= 1.5x` closer
   than the runner-up) and no two artworks tie for the same candidate.
5. Every unassigned candidate goes into the unassigned tray with its `page`
   number preserved. Each candidate is assigned to **at most one** artwork
   (move-only).

### API routes & worker dispatch

Mounted under `/api/v1` in `apps/api/src/app.ts` via a new `routes/pdfImport.ts`
(write logic in `pdfImport/` cores taking `userId`, no Hono types):

```
GET    /api/v1/catalogues/:catalogueId/import/pdf/active              member — caller's active/unfinished job, or null
POST   /api/v1/catalogues/:catalogueId/import/pdf                     member — create job + presign batch targets
POST   /api/v1/catalogues/:catalogueId/import/pdf/:jobId/presign      member — presign candidate originals/thumbs & scanned page renders
POST   /api/v1/catalogues/:catalogueId/import/pdf/:jobId/analyze      member — store transcript/candidates, claim daily quota, dispatch worker
POST   /api/v1/catalogues/:catalogueId/import/pdf/:jobId/retry        member — re-dispatch failed chunks only (spends no second daily slot)
GET    /api/v1/catalogues/:catalogueId/import/pdf/:jobId              member — poll job status, chunk progress, result or confirm progress
POST   /api/v1/catalogues/:catalogueId/import/pdf/:jobId/confirm      member — validate rows + photo assignments, mark confirming, dispatch worker
DELETE /api/v1/catalogues/:catalogueId/import/pdf/:jobId              member — discard job and sweep its staging/{user}/{cat}/{jobId}/ objects
```

- **Authorization**: every route checks `requireMemberCatalogue` first, and
  every `:jobId` route additionally requires `job.userId === callerId` and
  `job.collectionId === catalogueId` (returning `not-found` otherwise so one
  collaborator cannot probe another's staged import).
- **One unfinished job per member**: `GET …/import/pdf/active` and the
  `POST …/import/pdf` guard ask the same question through one query — same
  uploader, same Catalogue, `status NOT IN ('imported','failed','discarded')`
  and `expiresAt > now` — and answer that job or `null`. An expired row is
  left terminal-but-expired rather than lazily rewritten: `GET …/:jobId` still
  answers it so the browser can explain why Resume is unavailable, and
  `DELETE …/:jobId` clears it.
- **Resuming an uploading job is local-file identity**: the create body records
  the file's name and byte size beside its page count in the chunk state, and a
  re-picked file must match all three. A mismatch keeps the member on the file
  step with the mismatch named and Discard & start over still available; it
  never analyses a different PDF into the old job.
- **The job read names its uploader**: `uploaderId` is the row's `userId`,
  the only account fact on the wire, so a collaborator's Review can rebuild
  the staging key (`staging/{uploaderId}/{catalogueId}/{jobId}/…`) for the
  candidate thumbnails.
- **Discard is a status, not a row delete**: `DELETE …/:jobId` sets
  `status = 'discarded'` and then sweeps the job's own prefix, answering
  `204`. Keeping the row is what makes discard-and-recreate cost a daily
  analysis slot and lets the seven-day expiry retire it. A job that is
  `imported`, or `confirming` because a worker owns it, is refused with a
  conflict; every other state, including an expired one, may be discarded.
  The sweep is idempotent, so a retried DELETE is safe.
- **Worker dispatch**: `apps/api/src/lambda.ts` inspects the incoming event
  before `gatewayHeaders`: an internal payload `{ type: "pdf-import", action:
"analyze" | "confirm", jobId }` dispatches directly to the worker. In
  production (`AWS_LAMBDA_FUNCTION_NAME` set), the route invokes that function
  with `InvocationType: "Event"`; in local Bun dev, it triggers the worker
  in-process asynchronously; in integration tests, tests can either await the
  worker directly or drive the route.

### Media promotion, Sharp & sweep safety

- **Deferred Sharp at Confirm**: during `confirm`, for each selected row the
  worker mints `artworkId = mintId()` and processes that row's assigned
  `photos: [{ entryId, name }]`:
  1. Verify every `entryId` across the batch is unique and free
     (`assertEntriesFree`).
  2. Read the staged original at
     `staging/{userId}/{catalogueId}/{jobId}/{entryId}.{ext}`, verify its stored
     content type and `MAX_IMAGE_BYTES` length, decode with `orientSource`,
     encode the six `IMAGE_VARIANTS` with `generateVariants` (ignoring and never
     promoting the browser's temporary review thumbnail), write the final
     original + 6 WebP variants to
     `artworks/{namespaceId}/{catalogueId}/{artworkId}/photos/{entryId}_{key}.{ext}`
     (`promoteEntry` extended with optional `stagedArtworkId?: string`,
     defaulting to `artworkId`).
  3. Insert the artwork row (`status: IMPORTED_WORK_STATUS` = `"published"`,
     `userId: catalogue.userId` per ADR-0004) plus its `artwork_photos` (`order`
     = array index) and `artwork_photo_variants` rows inside per-work or
     small-batch transactions while updating `confirmProgress` (`completed /
total`) so a 150-work confirm streams live progress to the polling UI and
     remains idempotent on retry (skipping rows already recorded if retried).
  4. After commit, delete all staged objects under
     `staging/{userId}/{catalogueId}/{jobId}/` (confirmed, unassigned and
     temporary scanned page renders alike) and stamp `importedAt`.
- **Sweep protection**: `POST /catalogues/:catalogueId/maintenance/sweep` in
  `apps/api/src/routes/catalogues.ts` queries live `pdf_imports` ids for
  `(callerId, catalogue.id)` (`status` not in `'imported' | 'discarded'` and
  `expiresAt > now`) and skips any staged key whose `parsed.artworkId` is in
  that set.

### The shared contract

- `packages/shared/src/caps.ts`: `MAX_PDF_IMPORT_BYTES`, `MAX_PDF_IMPORT_PAGES`,
  `MAX_PDF_IMPORT_CANDIDATES`, `MIN_PDF_CANDIDATE_PX`,
  `DAILY_PDF_IMPORT_ANALYSES`.
- New `schemas/pdfImport.ts`, re-exported from `packages/shared/src/index.ts`
  (and indexed in `docs/architecture.md` and `packages/shared` surface list so
  `bun run check:docs` stays green): job status/read schemas, batch presign
  schemas, transcript + candidate metadata schemas, model chunk output schema,
  and confirm payload schema.

### The web

- **Routes** in `apps/web/src/routes.tsx`:
  - `/manage/catalogue/:catalogueId/import/pdf`
  - `/manage/catalogue/:catalogueId/import/pdf/:jobId`
    Lazy-loaded so `pdfjs-dist` never enters the main bundle.
- **Entry points**:
  - `apps/web/src/components/manage/CatalogueSettingsDataTab.tsx`: add an
    **Import from PDF** card beside **Import from CSV**.
  - `apps/web/src/components/manage/catalogue/ArtworksList.tsx`: add **Import
    from PDF** beside **Import from CSV** in the empty-catalogue state.
  - `apps/web/src/components/manage/CataloguePage.tsx`: add **Import from CSV**
    and **Import from PDF** to the existing `⋮` (`Catalogue actions`) menu above
    a `Menu.Divider` before `Settings` and `Deleted`.
- **Stepper stages** (`PdfImportPage.tsx`):
  1. **Select PDF** — `.pdf` Dropzone (`maxSize={MAX_PDF_IMPORT_BYTES}`), one
     file at a time, inline OpenRouter/OpenAI privacy notice + policy link, and
     an automatic Resume / Discard banner if `GET …/import/pdf/active` returns
     an unfinished job. Choosing a file starts the read immediately; there is
     no separate Next confirmation. While a job is unfinished, its Resume /
     Discard banner replaces the dropzone: another PDF cannot replace it. An
     `uploading` job is the exception and asks for the same file again.
  2. **Read document** — two-phase progress: browser extraction (`Reading page
18 of 73 · 24 candidate photos`) followed by server chunk analysis
     (`Reading details: pages 40–59 of 73`). Navigating away or refreshing
     preserves `:jobId` in the URL once analysis starts.
  3. **Review & match** —
     - Banner area: validation readiness count (same gate as `ReviewRowsStep`:
       every _selected_ row must satisfy `artworkSchema`), `skippedFields`
       notice if the PDF carried disabled fields, dropped-candidate count if
       `> 300`, scanned-page notice if any pages had no embedded photos, and
       **Try failed pages again** if any chunk failed.
     - Toolbar: **Add row**, **View source PDF** (opens local object URL modal/tab,
       or prompts a hidden `.pdf` file input to re-attach the local file after a
       refresh), and a toggle/drawer for the **Unassigned photos tray**. The
       tray shows every unassigned candidate and scan with its page (no page
       filter), and its button is filled orange with an alert icon whenever it
       is non-empty, so a missed photo is not easy to overlook.
     - Paginated `DataTable` (`25` / `50` per page) reusing `EditableCell`,
       `attachIssues` and `isRowImportable`, plus a **Photos** column showing
       assigned thumbnails (badge for count, drag reorder within a row's photo
       popover/drawer so index 0 is primary, remove back to tray, or assign from
       tray — move-only, capped at 10).
     - Footer: **Confirm N artworks** is always visible and disabled while any
       selected row is invalid. A red **Fix N rows to continue** button to its left pages
       to and focuses the first or next invalid cell, so a failure on page 3 of
       a large import is one click away; it disappears once every selected row
       is valid.
  4. **Import** — triggers `POST …/confirm`, polls `confirmProgress` (`Importing
42 of 128 artworks…`), and renders the final summary with a link back to
     the Catalogue.

### Configuration, infrastructure & migrations

- **Migration first**: `0015_pdf_imports` ships in its own PR before the API/web
  PRs ([AGENTS.md](../../AGENTS.md)).
- **Environment & CDK**:
  - `apps/api/src/env.ts` reads `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
    (defaulting `OPENROUTER_MODEL` to `"openai/gpt-5-nano"`).
  - `infra/cdk/src/arcula-stack.ts` passes both to `ApiFunction` and grants the
    function permission to invoke itself asynchronously (`lambda:InvokeFunction`
    scoped to its own ARN — note `fn.grantInvoke(fn)` in CDK can create a
    self-referential IAM policy cycle if written naively, so scope a
    `PolicyStatement` with ` Stack.of(this).formatArn({ service: "lambda",
resource: "function", resourceName: fn.functionName })` or test `cdk synth`
    explicitly in `infra/cdk/tests`).
  - `scripts/write-env-file.sh` and `scripts/deploy.sh` include
    `OPENROUTER_API_KEY` and optional `OPENROUTER_MODEL`.

## Testing Decisions

Per [docs/testing.md](../../docs/testing.md), every test must fail on a mutation
to our own rules rather than testing Mantine, Hono or Drizzle:

- **Shared unit (`packages/shared/tests`)**: caps and schemas — rejecting page
  counts `> 150`, byte sizes `> 350 MB`, duplicate `entryId`s across rows, rows
  exceeding `MAX_ARTWORK_PHOTOS`, invalid `acquisitionDate` strings, and unknown
  job statuses.
- **Pure unit — transcript, merge & linker (`apps/api/tests`)**:
  - Line grouping, `|` column gap insertion, and running-header stripping
    across multi-page fixtures.
  - Overlap merge: merging one work split across page 20/21 while preserving two
    distinct `"Untitled"` works on page 20 with `possibleDuplicate: true`.
  - Portfolio `artistName` prefill when blank vs preserving explicit
    attributions; stripping disabled Catalogue fields and reporting
    `skippedFields`.
  - Deterministic photo linker: single-work page auto-assign, multi-work page
    caption-proximity winner, ambiguous tie sent to tray, `fullPage` and `>= 3`
    repeated-page logo excluded from auto-assign, move-only invariant.
- **Browser PDF extractor unit (`apps/web/tests`)**: against small real PDF
  fixtures (born-digital with embedded photos + tiny icon + repeated logo, and a
  textless scanned page) — verifying `< 160 px` filtering, hash deduplication,
  scanned-page classification (zero candidates, rendered page image emitted),
  and upfront refusal above 150 pages.
- **API integration (`apps/api/tests`, against Postgres + SeaweedFS)**:
  - Full lifecycle: create job → stage candidate original + review thumb →
    analyze (mocking only the outbound OpenRouter `fetch` boundary) → partial
    chunk failure + targeted retry → confirm → verify artworks land
    `published`, Sharp generates all 6 WebP variants on final keys, browser
    review thumb is never promoted as a final variant, and `staging/` under
    `jobId` is emptied after commit.
  - Authorization & isolation: Collaborator A cannot read, confirm or discard
    Collaborator B's job (`404`), while Collaborator B _can_ start their own
    concurrent job in the same Catalogue; non-members get `403`.
  - Quota: 21st analysis in a UTC day returns `429 rate-limited`; retrying
    failed chunks on an existing job does not consume a second slot.
  - Sweep safety: `POST …/maintenance/sweep` preserves staged objects under a
    live `pdf_imports` job and deletes them once the job is discarded or
    expired.
- **Web component (`apps/web/tests`)**: Resume / Discard prompt on unfinished
  job, cell edit unblocking Confirm, **Add row**, moving a candidate photo from
  tray to row and row A to row B (verifying row A loses it), reordering photos
  so index 0 changes, local **View source PDF** fallback prompt after refresh,
  and the three entry points (`CataloguePage` menu, Settings → Data, empty
  state).
- **CDK (`infra/cdk/tests`)**: `ArculaStack` synthesises cleanly with the
  self-invoke IAM statement (no circular dependency) and carries the OpenRouter
  env vars.

## Out of Scope

- Standalone `.jpg` / `.png` / `.webp` uploads on the PDF import route.
- Importing PDFs above 150 pages or 350 MB, or automatic PDF splitting.
- Attaching the source PDF as an **Artwork document**, or uploading the full
  source PDF to S3 for cross-device source viewing.
- Copy-assigning a single candidate photo onto multiple artworks.
- A second vision model call to match candidate thumbnails to rows.
- Exposing PDF import as an MCP tool on the agent surface.
- Importing into `draft` status (confirmed human-reviewed imports always land
  `published`).

## Further Notes

- **Watch the CDK self-invoke ARN.** Granting a Lambda `InvokeFunction` on
  `fn.functionArn` directly attaches a policy to the function's role that
  references the function, which references the role — a classic CloudFormation
  cycle. Construct the ARN string from stack region/account + function name (or
  wildcard pattern scoped to the stack's function name) and pin `Template.fromStack`
  in `infra/cdk/tests`.
- **Keep `pdfjs-dist` strictly code-split.** Like `@react-pdf/renderer`, Vite
  must emit `pdfjs-dist` and its worker in a lazy chunk loaded only on
  `/manage/catalogue/:catalogueId/import/pdf*`.
