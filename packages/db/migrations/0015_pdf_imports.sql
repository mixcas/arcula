CREATE TABLE "pdf_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"userId" text NOT NULL,
	"collectionId" text NOT NULL,
	"fileName" text NOT NULL,
	"pageCount" integer NOT NULL,
	"status" text NOT NULL,
	"chunks" jsonb NOT NULL,
	"candidates" jsonb NOT NULL,
	"result" jsonb,
	"confirmPayload" jsonb,
	"confirmProgress" jsonb,
	"error" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"importedAt" timestamp with time zone,
	CONSTRAINT "pdf_imports_status_check" CHECK ("status" in ('uploading', 'analyzing', 'ready', 'confirming', 'imported', 'failed', 'discarded')),
	CONSTRAINT "pdf_imports_page_count_check" CHECK ("pageCount" between 1 and 150)
);
--> statement-breakpoint
ALTER TABLE "pdf_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "pdf_imports_user_collection_status_idx" ON "pdf_imports" USING btree ("userId","collectionId","status");--> statement-breakpoint
CREATE INDEX "pdf_imports_user_created_at_idx" ON "pdf_imports" USING btree ("userId","createdAt");
-- Hand-appended lock-down: 0006 locked down the tables that existed then, and
-- `pdf_imports` ships after it, so this migration carries the same treatment
-- for it. RLS is on above (generated from `enableRLS()`); a grant lives in
-- Postgres's ACL, not in the schema declaration, so drizzle-kit has no fact to
-- render and the revoke below is written by hand.
--
-- The existence guard is why this migration is portable: Supabase creates
-- `anon` and `authenticated`, while the local stack and CI have neither, so a
-- bare revoke would fail every `db:migrate` with `role "anon" does not exist`.
--
-- Deliberately NOT `FORCE ROW LEVEL SECURITY`: the application connects as the
-- table owner, which bypasses RLS. FORCE would subject the owner to the empty
-- policy set and blank every read, insert and the seed.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "pdf_imports" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "pdf_imports" FROM authenticated;
  END IF;
END $$;
