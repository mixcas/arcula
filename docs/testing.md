# Testing

[AGENTS.md](../AGENTS.md) carries the one question a test has to answer and the
mutation rule that makes the answer checkable. This document carries the rest of
the doctrine — the tiers, the catalogue of tests this repository refuses, what
the gate catches and what it does not, and the mechanics a test file has to get
right — because a reviewer needs the catalogue when judging a diff, and an
implementer needs the mechanics once, when writing the test.

It applies to every suite: `packages/shared/tests`, `packages/db/tests`,
`apps/api/tests`, `apps/web/tests`, `infra/cdk/tests` and the repository
tooling's own `scripts/tests`, which runs as `bun run test:scripts`.

## Three tiers

Three tiers, and the first is where nearly everything belongs:

1. **Pure logic over our own data.** Test directly, no DOM and no server:
   `variantSize` / `coverCrop` (`apps/api/src/media/variants.ts`),
   `parseAcquisitionDate` (`packages/shared/src/schemas/artworkImport.ts`),
   `sortPhotos` / `reindexPhotos` (`packages/shared/src/artworkPhotos.ts`),
   `catalogueLimitForTier` (`packages/shared/src/limits.ts`),
   `publicCatalogueState` / `publicFailure`
   (`apps/web/src/public/publicState.ts`),
   `catalogueSurface` (`apps/web/src/catalogueSurface.ts`),
   `resolveSkinOptions` (`apps/web/src/skins/registry.ts`), and the access
   verdict (`apps/api/src/access.ts`). Ours end to end, and where a real
   regression lives.
2. **Our value going into the library — only when the failure is invisible in
   review or in a screenshot.** `apps/web/tests/skinHost.test.tsx` reads the
   emitted style tags to prove `cssVariablesSelector` is not `:root`, because a
   skin's type scale leaking onto `/manage` appears in no screenshot anyone
   takes. The Basicx chrome tests read computed `pointer-events`, because jsdom
   does no hit testing and the bug was a link that looked live and went nowhere.
3. **Everything else — don't.** Copy that a `Text` renders, props handed to
   Mantine, a mock's call count with no behavioural meaning, a constant asserted
   against its own value.

## The mutation bar

[AGENTS.md](../AGENTS.md) states the bar: change the line a test claims to
cover, and if it stays green the test was not covering that. A test that fails
its own mutation earns its place; one that needs three separate mutations to
kill is usually two tests. A new test is therefore written by breaking the line
it exists to protect, watching it go red, and restoring the line — nothing else
tells you the test is doing any work.

## What the bar removes

Each of these could only fail by editing the thing it read:

- A constant against its own value. `MAX_ARTWORK_PHOTOS` is a product choice
  (`packages/shared/src/caps.ts`); asserting it equals `10` cross-checks nothing.
  A **correctness floor** is the other case and it stays: getting it wrong is a
  _silent_ failure rather than a changed preference.
- A set against itself — looping `Object.keys(ACCEPTED_IMAGE_TYPES)` through
  `isAcceptedImageType`, which is `type in ACCEPTED_IMAGE_TYPES`.
- A duplicate, checked at the stronger one first.
- Copy. Rendering a component and asserting a string we wrote appeared.
- A title claiming more than its assertion.

## Fixtures declare their world

A suite's fixture names the fields it records. A test that writes Serie,
Editions or Availability turns those fields on itself; only the defaults test
reads a Kind's defaults. Without the rule, a new default rewrites every suite
whose fixture silently inherited it — which is what the minimal-defaults change
did to twenty-one test files for two production files.

The two shapes differ in what the test is about:

- **A fixture catalogue names its deviations.** An API suite that creates a real
  Catalogue declares the fields it needs, so the fixture keeps recording them
  when the Kind's defaults change:

  ```ts
  const cid = await makeCatalogue(owner.userId, {
    kind: "collection",
    artworkFields: { serie: true, editions: true, availability: true },
  });
  ```

- **An all-fields fixture is built from the registry, not the defaults.** A pure
  or component test about layout, import or rendering needs every switch on and
  says so, whatever Kind the code under test handles:

  ```ts
  const everyFieldOn = Object.fromEntries(
    ARTWORK_FIELD_KEYS.map((field) => [field, true]),
  ) as ArtworkFieldStates;
  ```

Never resolve a Kind with no deviations and use the result as "all fields on":
that is a fixture inheriting an answer it did not declare, and the next default
change breaks a test about something else. The defaults test
(`packages/shared/tests/artworkFields.test.ts`) is the exception, because its
subject _is_ the table. This is a reviewer standard, not a lintable pattern: the
right fixture is the one whose fields the test would notice losing.

## What has not moved

The bar cuts one way and it is easy to overshoot it in a tidy-up. Unchanged:
the pure-logic half, essentially in full; every tier-2 DOM test; the API
integration suite (it drives the real app against the real local stack —
Postgres, SeaweedFS, Mailpit — so it is the one place the wire, the schema and
the storage path meet); and correct-altitude cases that happen to be near
neighbours of deleted ones.

## What the gate catches

`bun run check` runs the type checker over every package and `scripts`, then
ESLint, Prettier, `check:docs`, `check:wordmark` and `knip`; CI runs that
command verbatim before the suites that need no services. Three of those steps
are checks rather than formatters.

The pull-request workflow adds a second required job, `service-suites`, which
runs the API and web suites against the started services; the mechanics are in
"Test mechanics" below. The deploy workflows' pre-deploy gate still runs the
service-free action above, so a deploy does not start a database to build a
Lambda.

`knip` reports a module nothing reaches, a dependency nothing imports, an import
of a dependency the package does not declare, a duplicate export, and an export
nothing references at all.

`check:docs` reports a pointer into the navigation surface — the root
`AGENTS.md`, `README.md`, `DESIGN.md`, `GLOSSARY.md`, the docs tree, and the four
package instruction files (`apps/api`, `apps/web`, `packages/db` and
`infra/cdk`) — that resolves to nothing, naming the file and the line. Its
pointers are markdown links and inline-code spans anchored by a leading `/`,
`./` or `../` or by a known top-level directory.

`check:wordmark` redraws the mail wordmark from the product name and fails when
the committed PNG is not that image, so the one brand asset in the repository
cannot go stale behind a rename.

Both leave a gap, and both gaps are deliberate. `knip` does not report a symbol
exported only for its own test, because test usage counts as usage, nor a dead
member of an exported interface. `check:docs` skips absolute URLs, bare
anchors, fenced code blocks, globs and placeholders, and unanchored shorthand —
a bare name or a directory like `routes/` or `src/App.tsx` — so a stale path
written without an anchor is still a review call.

The `knip` config carries no `ignore` entries. Its one `ignoreBinaries` entry
names the system `openssl` the local HTTPS fixture invokes: a binary allowlist,
not a suppressed finding. It excludes two rules — `types`, because a
component's prop type is API even when knip cannot tell it from a dead one, and
`enumMembers`, which are read through their enum — and it keeps
`scripts/lambda-smoke.mjs` out of the in-repo project because the file is
analysed inside the staged Lambda package it is copied into. A suppression
carries a written reason in the config and is not added silently.

`check:docs` also holds every instruction file to a word ceiling: the root
`AGENTS.md` gets 800 words and each package file — `apps/api`, `apps/web`,
`packages/db` and `infra/cdk` — gets 400. The ceiling is inclusive, so a
document at exactly its limit passes; an over-limit document is reported by
file and count and fails the check. The measure is in
[`scripts/instructionBudget.ts`](../scripts/instructionBudget.ts) and the file
list with its ceilings is in [`scripts/checkDocs.ts`](../scripts/checkDocs.ts).

## Test mechanics

- **Component tests need an explicit `afterEach(cleanup)`.** Test files run per
  file with a `// @vitest-environment jsdom` docblock, and the vitest configs
  deliberately do **not** set `globals`, so Testing Library's automatic cleanup
  never registers. Without it, each render stays in the document and the next
  test's queries match the previous test's rows and dialogs. DOM matchers come
  from `import "@testing-library/jest-dom/vitest"`.
- **A `matchMedia` stub must answer an empty query with `true`.** In jsdom, a
  stub that answers `matches: false` for everything makes every
  `mantine-datatable` column vanish, leaving only the selection column. The
  datatable resolves a column's `visibleMediaQuery` through Mantine's
  `useMediaQuery`, which for a column without one calls `window.matchMedia("")`
  in an effect and overwrites its optimistic `true` with the stub's answer;
  Chrome answers an empty query with `true`. Stub `matches: query === ""`.
- **An async surface is asserted after its loaded state.** A component that
  renders a container before its data answers — the PDF preview's pager exists
  at `1 / 1` while pdf.js loads — must be waited on through the loaded content,
  not the container. `findByTestId("pdf-page-indicator")` proves the pager
  mounted; `waitFor(() => expect(indicator).toHaveTextContent("1 / 3"))` proves
  the document answered. Without the second wait the test passes locally and
  fails on a slower runner.
- **A lazy route's shell is asserted after the page mounts.** The Suspense
  fallback can carry the `ManageLayout`, so a route test's banner/main
  assertion passes before the lazy page replaces it. Wait for the page's own
  marker first (`findByTestId("pdf-builder-panel")`), then assert the shell; a
  shell that disappears with the fallback is exactly the bug the test exists to
  catch.
- **`useModals()` needs a `ModalsProvider`.** It throws without one, so any
  component under test that (transitively) renders a `modals.openConfirmModal`
  call needs `MantineProvider` + `ModalsProvider` + `MemoryRouter` wrapped
  around it.
- **`@mantine/modals` ships no stylesheet in v9.** Modal and Overlay styles come
  from `@mantine/core/styles.css`. `@mantine/notifications` does ship one, and
  `<Notifications />` must be mounted (it is, in `apps/web/src/entry-client.tsx`) for
  `notifications.show` to render.
- **A skin must not use a portaled Mantine component, and its tests need the
  carousel mock.** `Modal`, `Drawer`, `Menu`, `Popover`, `Select`, `Combobox`
  and `Tooltip` all render into `document.body`, outside the skin's scope, and
  would silently pick up the app theme. A skin's test suite also needs a mock
  for `@mantine/carousel` — embla measures real rects, so a real `Carousel`
  initialises against nothing in jsdom.
  `apps/web/tests/helpers/carouselMock.tsx` is that mock, loaded through an
  `async` `vi.mock` factory because `vi.mock` is hoisted above the imports.
- **`bun run test:api` and `bun run test:web` need the local stack.** `test:api`
  sources the resolved local environment and runs
  `stack-up.sh postgres s3 mailpit` before vitest. `test:web` needs those
  services and a running API: the root script runs `stack-up.sh`, then
  `scripts/ensure-api.sh`, which leaves an API of this checkout already
  listening on `PORT` alone, refuses one from another checkout, and otherwise
  starts this checkout's and polls `/api/health`. In CI the `service-suites`
  job starts the same three services from `docker-compose.ci.yml` and sets
  `ARCULA_STACK_EXTERNAL=1`, which makes `stack-up.sh` wait for those
  addresses instead of starting anything and ensure the media bucket the
  suites write into.
- **The API suite seeds the provider's `oauthResource` row before workers
  fork.** `@better-auth/oauth-provider` inserts that row at auth-context init
  with a find-then-create whose duplicate-key catch reads the error message for
  `unique|duplicate`; Drizzle wraps the violation as `Failed query: …` with the
  constraint error in `cause`, so the race is not caught. Parallel workers on a
  fresh database then reject the auth context instead of sharing the one row,
  which is why `apps/api/tests/globalSetup.ts` inserts it once in the main
  process, before any worker starts.
- **The API on a port names its checkout.** A dev server started from the main
  checkout keeps answering after a worktree begins, so the API carries
  `ARCULA_CHECKOUT` (put there by `ensure-api.sh` and by `apps/api`'s `dev`) and
  `/api/health` answers with it; production's body carries no such key.
  `ensure-api.sh` refuses a stranger with both paths, and the web transport
  (`apps/web/tests/helpers/stackFetch.ts`) asks once per worker before its first
  proxied request, so a bare `vitest run` cannot test another branch either. The
  way out is to stop that API or to give this checkout its own port — `PORT`,
  `AUTH_BASE_URL` and `CORS_ORIGINS` move together, so it is a recipe rather
  than a flag. `sh scripts/stack-down.sh api` stops the server by port when the
  checkout that started it is gone: a removed worktree leaves its API listening
  with no pid file of its own.
- **A worktree borrows the main checkout's stack, but gets its own port.**
  `.env` is gitignored; `sh scripts/worktree-new.sh <branch>` copies the main
  checkout's values into the worktree and rewrites `PORT`, `AUTH_BASE_URL` and
  `VITE_API_TARGET` to a port derived from the branch name (moved to the next
  free one), so two checkouts can run their API and web suites at once. An
  existing worktree without one copies the main `.env` and sets those three by
  hand — they move together. The compose project is still named after the main
  checkout, so `scripts/services.sh` exports `COMPOSE_PROJECT_NAME` and
  `docker-compose` reaches `arcula-postgres-1` rather than inventing a project
  named after the worktree directory. One database, one object store and one
  mail sink serve every checkout, and the shared services keep their data, pid
  and logs in the main checkout's `.stack/`. Two consequences: `stack-down.sh`
  run from a worktree stops that shared stack, and one database holds one
  schema — a branch carrying a migration owns the local DB while it is under
  test, so a sibling worktree must not assume the schema it expected. A fresh
  worktree also has no `node_modules`: `worktree-new.sh` runs both installs
  (the workspace's, then `infra/cdk`'s), which is what `bun run check` needs.
  Stop a worktree's API before removing the worktree: `sh scripts/stack-down.sh
api` finds it by port.
- **SeaweedFS readiness proves a write.** `scripts/stack-up.sh` keeps the
  S3-root check only as a fast pre-check, then puts a scratch object under
  `_readiness/` through `apps/api/src/storage.ts` — the API's own endpoint,
  bucket, credentials, region and path-style settings — reads the bytes back,
  compares them and deletes the key. The key is unique to one run and is
  deleted after a successful or failed write or read; a delete that itself
  fails is also a readiness failure, because the scratch object may remain. A
  gateway that answers `GET /` but cannot serve object I/O
  (no writable volume, an advertised address that no longer exists, or a lost
  `s3.leader` lock) exits the script non-zero before a suite starts, instead of
  the first API run reporting a wall of storage timeouts. The failure names the
  endpoint and bucket, prints the tail of `$STACK_STATE/logs/seaweedfs.log`
  when the checkout has one, and ends with the restart recipe below; the
  external CI stack, which has no such log, points at its compose service
  instead. The probe cannot prevent the gateway losing its leader lock
  mid-suite, which is out of scope.
- **A stale advertised address is one cause, not the only one.**
  `scripts/stack-up.sh` pins SeaweedFS to loopback, so a DHCP change cannot
  break a stack that script started; a `weed server` started before the pin, or
  by hand, advertises the address the machine had at the time, and its own
  replication then dials a host that may no longer exist. Storage tests answer
  `500` or time out with nothing pointing at the cause. Restart it:
  `pkill -f "weed server"`, then `sh scripts/stack-up.sh s3`.
- **The remote-image fixture generates its own certificate.** The suite's
  `beforeAll` runs the system `openssl` once to write a self-signed certificate
  to a temp directory. The fixture trusts it only by passing it as `ca` to the
  request — never by changing the process store — and injects the address
  resolver so its loopback server can be served while the real verdict stays
  the production one. Production never sees the injection.
