# Legacy id migration runbook

This is the operator runbook for the one-off #436 production operation that
shortens the legacy 32-hex Catalogue and Artwork ids to their first ten
characters, copies their final media to the new key prefixes, and keeps the old
page addresses working with a pre-SPA 308. It also covers the later cleanup of
the retained old media objects.

The tool is `scripts/legacy-id-migration.ts`. It is **manual and one-off**: it
must not run from a deploy, from CI or from development startup, and it has no
`package.json` script. Every mode is run by an operator, by hand, against the
environment named in the sourced file. The tool never changes a database row in
cleanup mode; apply does, in one short transaction.

The design record is [ADR-0007](../adr/0007-ids-are-ten-base62-characters.md):
the general rule remains that existing ids are not migrated, and this operation
is its one recorded exception.

## 1. Deploy the pre-SPA redirect first

Deploy the release that carries `apps/api/src/legacyAddress.ts` (ticket #438)
**before** the rename. The middleware only redirects when the derived short id
already names a row. Before the rename the short target does not exist, so every
old URL falls through and keeps working. After the rename, the same URL answers
a 308 because the target now exists; if the rename is rolled back, the old URLs
work again. Deploying the redirect first is what makes the operation safe to
reverse.

## 2. Take a fresh database backup and record it

Take a fresh database snapshot/backup. Record two facts and keep both until
cleanup has run and you are certain you will not roll back:

- the backup's path (apply requires it as a file path), and
- the time it was taken, as an ISO 8601 timestamp (cleanup requires it).

The snapshot is what makes the old media recoverable after the rename: it
restores rows that still name the old media keys.

## 3. Source the production environment and dry-run

From the repository root, source the production environment's values. The
environment file carries `DATABASE_URL`, `S3_ENDPOINT`, `S3_BUCKET` and the
other storage settings the tool reads:

```bash
# Production's file; if this environment uses the fallback, source that one.
set -a; . infra/cdk/.env.prod; set +a
```

Then run the dry run:

```bash
bun scripts/legacy-id-migration.ts --dry-run
```

Review **every** old-to-new id pair and every affected row and object count the
run prints. A dry run changes no database row and no storage object. Stop if any
legacy id is not exactly 32 lowercase hexadecimal characters, if two derived ids
collide, if a derived id already exists, if an active PDF import or any staged
upload exists, or if the media count is not the set you expect.

## 4. Apply the rename

```bash
bun scripts/legacy-id-migration.ts --apply --backup <existing non-empty file>
```

The backup path must name an existing, non-empty file; the tool refuses before
reaching the database or object store otherwise. Apply then:

1. copies each final media object whose key embeds a renamed Catalogue or
   Artwork id to the new key prefix, preserving the recorded content type and
   metadata, and verifies the copy's size and content type before the swap;
2. opens one transaction that takes `EXCLUSIVE` table locks on the affected
   tables — writes wait, reads continue — and renames the primary keys and every
   referring row together;
3. runs the post-apply checks: no legacy id remains, every renamed id exists,
   every reference resolves, every copied object matches its source, and every
   old media object is still retained.

A refusal leaves the old rows, references and objects untouched. Copies already
made before a later refusal are harmless; cleanup handles the retained old
objects.

## 5. Verify the live result

Before doing anything else, check:

- the new short Catalogue, Artwork and manage addresses load;
- every old address answers a permanent (308) redirect to the new one, including
  addresses with a query string, and the readable slug is unchanged;
- a private Catalogue is still private and a Protected Catalogue still asks for
  its password after the redirect — shortening an id is never a visibility
  change;
- photos and documents load from the new key prefixes;
- a deleted Catalogue or Artwork still answers not-found rather than being
  resurrected by the rename.

## 6. Hold the old media and the snapshot

Keep the old media objects and the database snapshot through the whole retention
window. They are what makes a rollback produce a working site: the restored rows
still name the old keys. Do not run cleanup early, and do not delete the
snapshot before the retention decision is final.

## 7. Clean up the retained old objects

Only after the retention window has elapsed, run:

```bash
bun scripts/legacy-id-migration.ts --cleanup \
  --backup-taken-at <ISO timestamp> \
  --retention-days <positive integer> \
  --confirm-retention
```

The timestamp is the one recorded in step 2 and the days are the retention
window you chose. All four parts are required; a missing or unknown argument
prints the usage text and exits 2, and an invalid timestamp or non-positive day
count is refused. The tool also refuses unless the window has elapsed, no
Catalogue or Artwork id is still legacy, no active PDF import exists and no
staged object exists.

Cleanup is **irreversible**. It changes no database row. For every final key, it
shortens any legacy Catalogue/Artwork segment, requires the short Catalogue and
Artwork rows to exist and the Artwork to belong to that Catalogue, and requires
the derived new key to exist; only then does it delete the old key. Anything
that fails a check is reported as skipped and kept. It then verifies that the
old keys are gone and the new keys remain, and reports failures non-zero.

## 8. Rollback

- **Before cleanup:** restore the database snapshot. The old rows come back and
  the old media objects are still present, so old addresses work again. This is
  why the snapshot and old media are held together.
- **After cleanup:** the old media is gone, so a snapshot restore alone cannot
  rebuild the old site. Cleanup must not precede the decision that rollback is
  no longer needed.

## 9. Why this is manual

The tool is a one-off data operation, not product code or a deploy step. It is
deliberately absent from the deploy workflows, CI and development startup, and
it has no package script: an operator runs it by hand, with the backup, the dry
run and the short write lock as the safeguards. A routine deploy cannot repeat
it.
