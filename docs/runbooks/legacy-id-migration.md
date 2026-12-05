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

Production Postgres is Supabase (Postgres 17, reached through the session
pooler). Take a logical dump to a file **within the last 24 hours** of the apply:
the tool refuses a backup file whose mtime is older than that, because an old
file is not the snapshot the rollback depends on.

A dashboard backup record is not a file path, so download it or use `pg_dump`.
The dump client must be at least the server's major version (17); the session
pooler's port 5432 accepts `pg_dump` — the transaction pooler's 6543 does not.

```bash
brew install libpq
export PATH="$(brew --prefix libpq)/bin:$PATH"
pg_dump --version
```

From the repository root, load production's values and dump to a file outside
the repository:

```bash
export ROOT="$PWD" ENV=prod
. scripts/environment.sh
load_env

export BACKUP_DIR="$HOME/Development/cas/arcula-backups"
mkdir -p "$BACKUP_DIR/prod"
chmod 700 "$BACKUP_DIR"
taken_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
dump="$BACKUP_DIR/prod/arcula-prod-$(date -u +%Y%m%dT%H%M%SZ).dump"

pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-acl \
  --file="$dump"

pg_restore --list "$dump" | head
```

`pg_restore --list` proves the file is readable and non-empty. Treat the dump as
sensitive: it contains every catalogue and account row, including password
hashes. Keep it outside the repo, readable only by you, and optionally encrypt
it — the tool only checks the file's existence, size and mtime, not its
contents.

Record two facts and keep both until cleanup has run and you are certain you
will not roll back:

- the dump's path (apply requires it as an existing, non-empty file path), and
- `taken_at`, the ISO 8601 time the dump completed (cleanup requires it).

The snapshot is what makes the old media recoverable after the rename: it
restores rows that still name the old media keys. The tool's 24-hour check uses
the file's mtime, so run apply before it expires; copying the file resets that
clock.

## 3. Source the production environment and dry-run

From the repository root, source the production environment through the
repository's loader. It resolves production's `.env.prod`, falls back to the
shared `.env` when production has only that file, and stops with the missing
filename rather than running with an empty environment. The file carries
`DATABASE_URL` and the deploy's other secrets:

```bash
export ROOT="$PWD" ENV=prod
. scripts/environment.sh
load_env
```

The deployed Lambda receives its storage settings from CDK, so the environment
file does not carry them. An operator running the tool from a laptop must supply
the same facts explicitly: the bucket name from the stack output, the regional
endpoint, and AWS credentials with read/write/delete access to that bucket.

```bash
export S3_ENDPOINT="https://s3.us-east-1.amazonaws.com"
export S3_REGION="us-east-1"
export S3_BUCKET="$(aws cloudformation describe-stacks \
  --stack-name Arcula --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`MediaBucket`].OutputValue' \
  --output text)"

# Credentials come from the default AWS chain: AWS_PROFILE/SSO, or
# S3_ACCESS_KEY/S3_SECRET_KEY when the environment carries static keys.
aws s3 ls "s3://$S3_BUCKET/" --region us-east-1
```

If that listing fails, fix the AWS credentials before going further: the dry
run lists the bucket, and apply copies and deletes objects there.

Run the tool with **`--no-env-file`**. The repository's root `.env` belongs to
the local stack — it carries SeaweedFS's static `S3_ACCESS_KEY`/`S3_SECRET_KEY`
and a local `DATABASE_URL` — and Bun loads it automatically for any
`bun scripts/...` invocation. `--no-env-file` keeps that file out of a real-AWS
run, so the exports above are the whole environment the tool sees. Without it,
the static local keys override the AWS credential chain and AWS rejects them.

Then run the dry run:

```bash
bun --no-env-file scripts/legacy-id-migration.ts --dry-run
```

Review **every** old-to-new id pair and every affected row and object count the
run prints. A dry run changes no database row and no storage object. Stop if any
legacy id is not exactly 32 lowercase hexadecimal characters, if two derived ids
collide, if a derived id already exists, if an active PDF import or any staged
upload exists, or if the media count is not the set you expect.

## 4. Apply the rename

```bash
bun --no-env-file scripts/legacy-id-migration.ts --apply --backup "$dump"
```

`$dump` is the file created in step 2. The backup path must name an existing,
non-empty file taken within the last 24 hours; the tool refuses before reaching
the database or object store otherwise.
Apply then:

1. copies each final media object whose key embeds a renamed Catalogue or
   Artwork id to the new key prefix, preserving and then comparing the recorded
   content type, custom metadata and size. Before the database swap it asserts
   that every planned move has a verified copy and that the verified count
   equals the planned count;
2. opens one transaction that takes `EXCLUSIVE` table locks on the affected
   tables — writes wait, reads continue — re-checks under that lock that no
   active, unexpired PDF import exists, and only then renames the primary keys
   and every referring row together;
3. runs the post-apply checks: no legacy id remains, every renamed id exists,
   every reference resolves, every copied object matches its source, and every
   old media object is still retained.

The staged-upload check runs immediately before the transaction, not under it:
S3 is not covered by the database lock. A staged upload that appears in that
narrow window is the one residual race; it is not rewritten, and its catalogue
prefix would be left under the old id. The dry run and the immediate pre-apply
check are what keep that window as small as the database allows, and the check
is taken from the same listing regardless. Apply never lists S3 while holding
the table lock, because that would extend the write freeze by the object-store
round trip.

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
bun --no-env-file scripts/legacy-id-migration.ts --cleanup \
  --backup-taken-at "$taken_at" \
  --retention-days <positive integer> \
  --confirm-retention
```

`$taken_at` is the value recorded in step 2 and the days are the retention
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
