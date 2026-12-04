import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BACKUP_MAX_AGE_MS,
  RENAME_REFERENCES,
  activeImportRefusal,
  backupRefusal,
  copyCountRefusal,
  copyVerificationRefusal,
  parseArgs,
  planCleanup,
  planLegacyRename,
  postApplyRefusals,
  type CleanupInput,
  type CleanupResult,
  type LegacyRenameInput,
  type LegacyRenamePlan,
  type LegacyRenameResult,
} from "../legacy-id-migration";

const legacyCatalogue = "743b2238c86f425182cc06c6b68ef95c";
const legacyArtwork = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const shortCatalogue = "aB3d9Kx2Qp";
const shortArtwork = "Z9yX8wV7uT";
const namespace = "nS4mP1qR7v";
const now = new Date("2026-01-01T00:00:00Z");

const catalogueRow = (id: string) => ({
  id,
  mediaNamespaceId: namespace,
  userId: "user-one",
});

const artworkRow = (id: string, catalogueId: string) => ({ id, catalogueId });

const baseInput = (
  overrides: Partial<LegacyRenameInput> = {},
): LegacyRenameInput => ({
  catalogues: [],
  artworks: [],
  collaborators: [],
  invitations: [],
  accessGrants: [],
  unlockAttempts: [],
  selections: [],
  pdfImports: [],
  photos: [],
  documents: [],
  selectionWorks: [],
  mediaKeys: [],
  stagingKeys: [],
  now,
  ...overrides,
});

function expectPlan(result: LegacyRenameResult): LegacyRenamePlan {
  if (!result.ok) {
    throw new Error(
      `expected a plan, got refusals: ${result.refusals.join("; ")}`,
    );
  }
  return result.plan;
}

function expectRefusals(result: LegacyRenameResult): string[] {
  if (result.ok) throw new Error("expected refusals, got a plan");
  return result.refusals;
}

describe("planLegacyRename mapping", () => {
  it("returns every old-to-new pair, deriving the first ten characters", () => {
    const otherCatalogue = "0123456789abcdef0123456789abcdef";
    const otherArtwork = "fedcba9876543210fedcba9876543210";

    const plan = expectPlan(
      planLegacyRename(
        baseInput({
          catalogues: [
            catalogueRow(legacyCatalogue),
            catalogueRow(otherCatalogue),
          ],
          artworks: [
            artworkRow(legacyArtwork, legacyCatalogue),
            artworkRow(otherArtwork, otherCatalogue),
          ],
        }),
      ),
    );

    expect(plan.catalogues).toEqual([
      { oldId: legacyCatalogue, newId: "743b2238c8" },
      { oldId: otherCatalogue, newId: "0123456789" },
    ]);
    expect(plan.artworks).toEqual([
      { oldId: legacyArtwork, newId: "a1b2c3d4e5" },
      { oldId: otherArtwork, newId: "fedcba9876" },
    ]);
  });

  it("leaves already-short minted ids alone", () => {
    const plan = expectPlan(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(shortCatalogue)],
          artworks: [artworkRow(shortArtwork, shortCatalogue)],
        }),
      ),
    );

    expect(plan.catalogues).toEqual([]);
    expect(plan.artworks).toEqual([]);
    expect(plan.counts.catalogues).toBe(0);
    expect(plan.counts.artworks).toBe(0);
  });

  it("returns ok with no refusals for a clean input", () => {
    const result = planLegacyRename(baseInput());

    expect(result).toEqual({
      ok: true,
      plan: {
        catalogues: [],
        artworks: [],
        mediaMoves: [],
        counts: {
          catalogues: 0,
          artworks: 0,
          artworkCatalogueRefs: 0,
          collaborators: 0,
          invitations: 0,
          accessGrants: 0,
          unlockAttempts: 0,
          selections: 0,
          pdfImports: 0,
          photos: 0,
          documents: 0,
          selectionWorks: 0,
          mediaObjects: 0,
        },
      },
    });
  });
});

describe("RENAME_REFERENCES", () => {
  it("covers every referring column the rename must update", () => {
    // The destructive path's completeness floor: removing a table here would
    // silently orphan its rows, so the exact set is asserted once.
    expect(RENAME_REFERENCES).toEqual({
      catalogue: [
        { table: "artworks", column: "collectionId" },
        { table: "collection_collaborators", column: "collectionId" },
        { table: "collection_invitations", column: "collectionId" },
        { table: "collection_access_grants", column: "collectionId" },
        { table: "collection_unlock_attempts", column: "collectionId" },
        { table: "selections", column: "collectionId" },
        { table: "pdf_imports", column: "collectionId" },
      ],
      artwork: [
        { table: "artwork_photos", column: "artworkId" },
        { table: "artwork_documents", column: "artworkId" },
        { table: "selection_works", column: "artworkId" },
      ],
    });
  });
});

describe("planLegacyRename id shapes", () => {
  const unexpected = [
    "A".repeat(32),
    legacyCatalogue.slice(1),
    legacyCatalogue + "a",
    "743b2238-c86f-4251-82cc-06c6b68ef95c",
  ];

  for (const id of unexpected) {
    it(`refuses the catalogue id ${id}`, () => {
      const refusals = expectRefusals(
        planLegacyRename(baseInput({ catalogues: [catalogueRow(id)] })),
      );

      expect(refusals.join("\n")).toContain(id);
      expect(refusals.join("\n")).toContain("collections");
    });
  }

  it("refuses an unexpected artwork id and names the artworks table", () => {
    const id = "A".repeat(32);
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          artworks: [artworkRow(id, shortCatalogue)],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain(id);
    expect(refusals.join("\n")).toContain("artworks");
  });
});

describe("planLegacyRename collisions", () => {
  it("refuses two catalogue ids that derive the same new id", () => {
    const first = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const second = "aaaaaaaaaabbbbbbbbbbbbbbbbbbbbbb";

    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(first), catalogueRow(second)],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("aaaaaaaaaa");
    expect(refusals.join("\n")).toContain("both derive");
  });

  it("refuses a derived catalogue id that already exists", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          catalogues: [
            catalogueRow(legacyCatalogue),
            catalogueRow("743b2238c8"),
          ],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("743b2238c8");
    expect(refusals.join("\n")).toContain("collections");
  });

  it("refuses a derived artwork id that already exists", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          artworks: [
            artworkRow(legacyArtwork, shortCatalogue),
            artworkRow("a1b2c3d4e5", shortCatalogue),
          ],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("a1b2c3d4e5");
    expect(refusals.join("\n")).toContain("artworks");
  });

  it("refuses a derived catalogue id already used by a referring row", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(legacyCatalogue)],
          collaborators: [{ catalogueId: "743b2238c8" }],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("743b2238c8");
    expect(refusals.join("\n")).toContain("collection_collaborators");
  });

  it("refuses a derived artwork id already used by a referring row", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          artworks: [artworkRow(legacyArtwork, shortCatalogue)],
          photos: [{ artworkId: "a1b2c3d4e5" }],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("a1b2c3d4e5");
    expect(refusals.join("\n")).toContain("artwork_photos");
  });
});

describe("planLegacyRename in-flight work", () => {
  const pdfImport = (
    status: string,
    expiresAt: Date,
  ): { catalogueId: string; status: string; expiresAt: Date } => ({
    catalogueId: legacyCatalogue,
    status,
    expiresAt,
  });

  it("refuses an active non-terminal PDF import", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(legacyCatalogue)],
          pdfImports: [pdfImport("ready", new Date("2026-01-02T00:00:00Z"))],
        }),
      ),
    );

    expect(refusals.join("\n")).toMatch(/PDF import/);
    expect(refusals.join("\n")).toContain(legacyCatalogue);
  });

  it("refuses an active PDF import in an unrelated catalogue", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(legacyCatalogue)],
          pdfImports: [
            {
              catalogueId: shortCatalogue,
              status: "uploading",
              expiresAt: new Date("2026-01-02T00:00:00Z"),
            },
          ],
        }),
      ),
    );

    expect(refusals.join("\n")).toMatch(/PDF import/);
    expect(refusals.join("\n")).toContain(shortCatalogue);
  });

  for (const status of ["imported", "failed", "discarded"]) {
    it(`does not refuse a terminal ${status} PDF import`, () => {
      const plan = expectPlan(
        planLegacyRename(
          baseInput({
            catalogues: [catalogueRow(legacyCatalogue)],
            pdfImports: [pdfImport(status, new Date("2026-01-02T00:00:00Z"))],
          }),
        ),
      );

      expect(plan.counts.pdfImports).toBe(1);
    });
  }

  it("does not refuse an expired active PDF import", () => {
    const plan = expectPlan(
      planLegacyRename(
        baseInput({
          catalogues: [catalogueRow(legacyCatalogue)],
          pdfImports: [pdfImport("ready", new Date("2025-12-31T23:59:59Z"))],
        }),
      ),
    );

    expect(plan.counts.catalogues).toBe(1);
    expect(plan.counts.pdfImports).toBe(1);
  });

  it("refuses while any staged object exists", () => {
    const refusals = expectRefusals(
      planLegacyRename(
        baseInput({
          stagingKeys: ["staging/user/catalogue/artwork/page.pdf"],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("staging/");
  });
});

describe("planLegacyRename counts", () => {
  it("counts renamed rows and only references to renamed ids", () => {
    const plan = expectPlan(
      planLegacyRename(
        baseInput({
          catalogues: [
            catalogueRow(legacyCatalogue),
            catalogueRow(shortCatalogue),
          ],
          artworks: [
            artworkRow(legacyArtwork, legacyCatalogue),
            artworkRow(shortArtwork, legacyCatalogue),
            artworkRow("Qw3rTy5uIo", shortCatalogue),
          ],
          collaborators: [
            { catalogueId: legacyCatalogue },
            { catalogueId: legacyCatalogue },
            { catalogueId: shortCatalogue },
          ],
          invitations: [
            { catalogueId: legacyCatalogue },
            { catalogueId: shortCatalogue },
          ],
          accessGrants: [{ catalogueId: legacyCatalogue }],
          unlockAttempts: [
            { catalogueId: legacyCatalogue },
            { catalogueId: legacyCatalogue },
            { catalogueId: shortCatalogue },
          ],
          selections: [
            { catalogueId: legacyCatalogue },
            { catalogueId: shortCatalogue },
          ],
          pdfImports: [
            {
              catalogueId: legacyCatalogue,
              status: "imported",
              expiresAt: new Date("2026-01-02T00:00:00Z"),
            },
            {
              catalogueId: shortCatalogue,
              status: "imported",
              expiresAt: new Date("2026-01-02T00:00:00Z"),
            },
          ],
          photos: [
            { artworkId: legacyArtwork },
            { artworkId: legacyArtwork },
            { artworkId: "Qw3rTy5uIo" },
          ],
          documents: [{ artworkId: legacyArtwork }],
          selectionWorks: [
            { artworkId: legacyArtwork },
            { artworkId: legacyArtwork },
            { artworkId: legacyArtwork },
            { artworkId: shortArtwork },
            { artworkId: shortArtwork },
          ],
        }),
      ),
    );

    expect(plan.counts).toEqual({
      catalogues: 1,
      artworks: 1,
      artworkCatalogueRefs: 2,
      collaborators: 2,
      invitations: 1,
      accessGrants: 1,
      unlockAttempts: 2,
      selections: 1,
      pdfImports: 1,
      photos: 2,
      documents: 1,
      selectionWorks: 3,
      mediaObjects: 0,
    });
  });
});

describe("planLegacyRename media", () => {
  it("rewrites only the catalogue and artwork segments and keeps the namespace", () => {
    const bothLegacy =
      `artworks/${namespace}/${legacyCatalogue}/${legacyArtwork}` +
      "/photos/entry1_original.jpg";
    const shortCatalogueWithLegacyArtwork =
      `artworks/${namespace}/${shortCatalogue}/${legacyArtwork}` +
      "/documents/entry2_original.pdf";
    const legacyCatalogueWithShortArtwork =
      `artworks/${namespace}/${legacyCatalogue}/${shortArtwork}` +
      "/photos/entry3_large.webp";
    const alreadyShort =
      `artworks/${namespace}/${shortCatalogue}/${shortArtwork}` +
      "/photos/entry4_original.jpg";
    const notAKey = "not/a/final/key.jpg";

    const plan = expectPlan(
      planLegacyRename(
        baseInput({
          catalogues: [
            catalogueRow(legacyCatalogue),
            catalogueRow(shortCatalogue),
          ],
          artworks: [
            artworkRow(legacyArtwork, legacyCatalogue),
            artworkRow(shortArtwork, shortCatalogue),
          ],
          mediaKeys: [
            bothLegacy,
            shortCatalogueWithLegacyArtwork,
            legacyCatalogueWithShortArtwork,
            alreadyShort,
            notAKey,
          ],
        }),
      ),
    );

    expect(plan.mediaMoves).toEqual([
      {
        fromKey: bothLegacy,
        toKey:
          `artworks/${namespace}/743b2238c8/a1b2c3d4e5` +
          "/photos/entry1_original.jpg",
      },
      {
        fromKey: shortCatalogueWithLegacyArtwork,
        toKey:
          `artworks/${namespace}/${shortCatalogue}/a1b2c3d4e5` +
          "/documents/entry2_original.pdf",
      },
      {
        fromKey: legacyCatalogueWithShortArtwork,
        toKey:
          `artworks/${namespace}/743b2238c8/${shortArtwork}` +
          "/photos/entry3_large.webp",
      },
    ]);
    expect(plan.counts.mediaObjects).toBe(3);
  });
});

describe("backupRefusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "arcula-backup-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("refuses a path that does not exist", () => {
    expect(backupRefusal(join(dir, "missing.dump"))).toMatch(/does not exist/);
  });

  it("refuses an empty file", () => {
    const path = join(dir, "empty.dump");
    writeFileSync(path, "");
    expect(backupRefusal(path)).toMatch(/is empty/);
  });

  it("accepts a fresh non-empty file", () => {
    const path = join(dir, "backup.dump");
    writeFileSync(path, "-- a database backup\n");
    expect(backupRefusal(path)).toBeNull();
  });

  it("refuses a file older than the freshness window", () => {
    const path = join(dir, "stale.dump");
    writeFileSync(path, "-- an old database backup\n");
    const stale = new Date(Date.now() - BACKUP_MAX_AGE_MS - 60_000);
    utimesSync(path, stale, stale);

    expect(backupRefusal(path)).toMatch(/older than 24 hours/);
  });
});

describe("copyVerificationRefusal", () => {
  const source = {
    contentLength: 42,
    contentType: "image/jpeg",
    metadata: { name: "sketch%2001.png" },
  };

  it("passes when size, content type and metadata match", () => {
    expect(copyVerificationRefusal(source, { ...source })).toBeNull();
  });

  it("refuses a size mismatch", () => {
    expect(
      copyVerificationRefusal(source, {
        ...source,
        contentLength: 41,
      }),
    ).toMatch(/size/);
  });

  it("refuses a content-type mismatch", () => {
    expect(
      copyVerificationRefusal(source, {
        ...source,
        contentType: "image/png",
      }),
    ).toMatch(/content type/);
  });

  it("refuses a metadata mismatch", () => {
    expect(
      copyVerificationRefusal(source, {
        ...source,
        metadata: { name: "other.png" },
      }),
    ).toMatch(/metadata/);
  });

  it("refuses missing source metadata that the copy carries", () => {
    expect(
      copyVerificationRefusal(
        { ...source, metadata: {} },
        { ...source, metadata: { name: "sketch%2001.png" } },
      ),
    ).toMatch(/metadata/);
  });
});

describe("copyCountRefusal", () => {
  const planned = [
    { toKey: "artworks/n/c/a/photos/e1.jpg" },
    { toKey: "artworks/n/c/a/docs/e2.pdf" },
  ];

  it("passes when every planned move has a verified copy", () => {
    expect(
      copyCountRefusal(
        planned,
        planned.map((move) => move.toKey),
      ),
    ).toBeNull();
  });

  it("refuses a planned move with no verified copy", () => {
    expect(copyCountRefusal(planned, [planned[0].toKey])).toMatch(
      /no verified copy/,
    );
  });

  it("refuses when the verified count differs from the plan", () => {
    expect(
      copyCountRefusal(planned, [
        ...planned.map((move) => move.toKey),
        "artworks/n/c/a/photos/extra.jpg",
      ]),
    ).toMatch(/verified 3 copied object\(s\) but planned 2/);
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const backupTakenAt = new Date("2026-01-01T00:00:00Z");
const afterRetention = new Date(backupTakenAt.getTime() + 30 * DAY_MS);
const retentionDays = 30;
const otherCatalogue = "Zx9Yw8Vu7T";
const shortLegacyCatalogue = "743b2238c8";
const shortLegacyArtwork = "a1b2c3d4e5";

const oldPhotoKey =
  `artworks/${namespace}/${legacyCatalogue}/${legacyArtwork}` +
  "/photos/entry1_original.jpg";
const newPhotoKey =
  `artworks/${namespace}/${shortLegacyCatalogue}/${shortLegacyArtwork}` +
  "/photos/entry1_original.jpg";

const cleanupInput = (overrides: Partial<CleanupInput> = {}): CleanupInput => ({
  catalogueIds: [shortLegacyCatalogue],
  artworks: [artworkRow(shortLegacyArtwork, shortLegacyCatalogue)],
  finalKeys: [],
  stagingKeys: [],
  pdfImports: [],
  now: afterRetention,
  backupTakenAt,
  retentionDays,
  ...overrides,
});

function expectCleanup(result: CleanupResult): CleanupResult & { ok: true } {
  if (!result.ok) {
    throw new Error(
      `expected cleanup, got refusals: ${result.refusals.join("; ")}`,
    );
  }
  return result as CleanupResult & { ok: true };
}

function expectCleanupRefusals(result: CleanupResult): string[] {
  expect(result.ok).toBe(false);
  expect(result.deletions).toEqual([]);
  return result.refusals;
}

describe("activeImportRefusal", () => {
  it("passes when no import is active under the lock", () => {
    expect(activeImportRefusal(undefined)).toBeNull();
  });

  it("refuses an import seen under the transaction lock", () => {
    expect(
      activeImportRefusal({ collectionId: legacyCatalogue, status: "ready" }),
    ).toMatch(/active PDF import/);
  });
});

describe("parseArgs", () => {
  const timestamp = "2026-01-01T00:00:00Z";

  it("parses --dry-run", () => {
    expect(parseArgs(["--dry-run"])).toEqual({ kind: "dry-run" });
  });

  it("parses --apply with its backup path", () => {
    expect(parseArgs(["--apply", "--backup", "/tmp/backup.dump"])).toEqual({
      kind: "apply",
      backup: "/tmp/backup.dump",
    });
  });

  it("refuses an apply without a backup path", () => {
    expect(parseArgs(["--apply"])).toBeNull();
    expect(parseArgs(["--apply", "--backup"])).toBeNull();
  });

  it("refuses a missing or unknown mode", () => {
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(["--nonsense"])).toBeNull();
  });

  it("requires every cleanup part, including the retention confirmation", () => {
    const complete = [
      "--cleanup",
      "--backup-taken-at",
      timestamp,
      "--retention-days",
      "30",
      "--confirm-retention",
    ];
    expect(parseArgs(complete)).toEqual({
      kind: "cleanup",
      backupTakenAt: new Date(timestamp),
      retentionDays: 30,
    });

    for (const missing of [
      "--confirm-retention",
      "--backup-taken-at",
      "--retention-days",
      "--cleanup",
    ]) {
      const args = complete.filter((arg) => arg !== missing);
      expect(parseArgs(args)).toBeNull();
    }
  });

  for (const days of ["0", "-1", "1.5", "abc"]) {
    it(`refuses retention days of ${days}`, () => {
      expect(
        parseArgs([
          "--cleanup",
          "--backup-taken-at",
          timestamp,
          "--retention-days",
          days,
          "--confirm-retention",
        ]),
      ).toBeNull();
    });
  }
});

describe("planCleanup retention gate", () => {
  for (const days of [0, -1, 1.5, Number.NaN]) {
    it(`refuses retention days of ${days}`, () => {
      const refusals = expectCleanupRefusals(
        planCleanup(cleanupInput({ retentionDays: days })),
      );

      expect(refusals.join("\n")).toMatch(/positive integer/);
    });
  }

  it("refuses an invalid backup timestamp", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(cleanupInput({ backupTakenAt: new Date("not a date") })),
    );

    expect(refusals.join("\n")).toContain("not a valid timestamp");
  });

  it("refuses a backup taken in the future", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(
        cleanupInput({
          backupTakenAt: new Date(afterRetention.getTime() + DAY_MS),
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("in the future");
  });

  it("refuses while the retention window has not elapsed", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(
        cleanupInput({
          now: new Date(backupTakenAt.getTime() + 29 * DAY_MS),
          finalKeys: [oldPhotoKey, newPhotoKey],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("retention window has not elapsed");
  });

  it("allows cleanup when the window has exactly elapsed", () => {
    const plan = expectCleanup(
      planCleanup(cleanupInput({ finalKeys: [oldPhotoKey, newPhotoKey] })),
    );

    expect(plan.deletions).toEqual([
      { oldKey: oldPhotoKey, newKey: newPhotoKey },
    ]);
  });
});

describe("planCleanup incomplete state and in-flight work", () => {
  it("refuses while a legacy Catalogue id remains", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(cleanupInput({ catalogueIds: [legacyCatalogue] })),
    );

    expect(refusals.join("\n")).toContain(legacyCatalogue);
    expect(refusals.join("\n")).toContain("did not complete");
  });

  it("refuses while a legacy Artwork id remains", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(
        cleanupInput({
          artworks: [artworkRow(legacyArtwork, shortCatalogue)],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain(legacyArtwork);
    expect(refusals.join("\n")).toContain("did not complete");
  });

  it("refuses while an active PDF import exists", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(
        cleanupInput({
          pdfImports: [
            {
              catalogueId: shortCatalogue,
              status: "ready",
              expiresAt: new Date(afterRetention.getTime() + DAY_MS),
            },
          ],
        }),
      ),
    );

    expect(refusals.join("\n")).toMatch(/PDF import/);
  });

  it("does not refuse a terminal or expired PDF import", () => {
    const plan = expectCleanup(
      planCleanup(
        cleanupInput({
          pdfImports: [
            {
              catalogueId: shortCatalogue,
              status: "imported",
              expiresAt: new Date(afterRetention.getTime() + DAY_MS),
            },
            {
              catalogueId: shortCatalogue,
              status: "ready",
              expiresAt: new Date(afterRetention.getTime() - DAY_MS),
            },
          ],
        }),
      ),
    );

    expect(plan.deletions).toEqual([]);
  });

  it("refuses while any staged object exists", () => {
    const refusals = expectCleanupRefusals(
      planCleanup(
        cleanupInput({
          stagingKeys: ["staging/user/catalogue/artwork/page.pdf"],
        }),
      ),
    );

    expect(refusals.join("\n")).toContain("staging/");
  });
});

describe("planCleanup deletions", () => {
  it("deletes an old key whose short rows and new key exist", () => {
    const plan = expectCleanup(
      planCleanup(
        cleanupInput({
          finalKeys: [oldPhotoKey, newPhotoKey],
        }),
      ),
    );

    expect(plan.deletions).toEqual([
      { oldKey: oldPhotoKey, newKey: newPhotoKey },
    ]);
    expect(plan.skipped).toEqual([
      { key: newPhotoKey, reason: "key already uses the current ids" },
    ]);
  });

  it("deletes a document old key with the document builder", () => {
    const oldDocumentKey =
      `artworks/${namespace}/${legacyCatalogue}/${legacyArtwork}` +
      "/documents/entry2_original.pdf";
    const newDocumentKey =
      `artworks/${namespace}/743b2238c8/a1b2c3d4e5` +
      "/documents/entry2_original.pdf";

    const plan = expectCleanup(
      planCleanup(
        cleanupInput({
          finalKeys: [oldDocumentKey, newDocumentKey],
        }),
      ),
    );

    expect(plan.deletions).toEqual([
      { oldKey: oldDocumentKey, newKey: newDocumentKey },
    ]);
  });

  it("never deletes a current short-key object", () => {
    const currentKey =
      `artworks/${namespace}/${shortCatalogue}/${shortArtwork}` +
      "/photos/entry3_original.jpg";

    const plan = expectCleanup(
      planCleanup(cleanupInput({ finalKeys: [currentKey] })),
    );

    expect(plan.deletions).toEqual([]);
    expect(plan.skipped).toEqual([
      { key: currentKey, reason: "key already uses the current ids" },
    ]);
  });

  it("keeps an old key whose new key does not exist", () => {
    const plan = expectCleanup(
      planCleanup(cleanupInput({ finalKeys: [oldPhotoKey] })),
    );

    expect(plan.deletions).toEqual([]);
    expect(plan.skipped).toEqual([
      {
        key: oldPhotoKey,
        reason: `new key "${newPhotoKey}" does not exist`,
      },
    ]);
  });

  it("keeps an old key whose artwork belongs to another catalogue", () => {
    const plan = expectCleanup(
      planCleanup(
        cleanupInput({
          catalogueIds: [shortLegacyCatalogue, otherCatalogue],
          artworks: [artworkRow(shortLegacyArtwork, otherCatalogue)],
          finalKeys: [oldPhotoKey, newPhotoKey],
        }),
      ),
    );

    expect(plan.deletions).toEqual([]);
    expect(plan.skipped).toContainEqual({
      key: oldPhotoKey,
      reason:
        `Artwork "${shortLegacyArtwork}" belongs to Catalogue ` +
        `"${otherCatalogue}", not "${shortLegacyCatalogue}"`,
    });
  });

  it("rewrites only the catalogue segment when the artwork id is already short", () => {
    const oldKey =
      `artworks/${namespace}/${legacyCatalogue}/${shortArtwork}` +
      "/photos/entry4_original.jpg";
    const newKey =
      `artworks/${namespace}/${shortLegacyCatalogue}/${shortArtwork}` +
      "/photos/entry4_original.jpg";

    const plan = expectCleanup(
      planCleanup(
        cleanupInput({
          artworks: [artworkRow(shortArtwork, shortLegacyCatalogue)],
          finalKeys: [oldKey, newKey],
        }),
      ),
    );

    expect(plan.deletions).toEqual([{ oldKey, newKey }]);
  });
});

describe("postApplyRefusals", () => {
  it("returns no failures for a clean result", () => {
    expect(
      postApplyRefusals({
        remainingLegacyIds: [],
        missingNewIds: [],
        remainingOldIds: [],
        staleReferences: [],
        missingMediaKeys: [],
        mismatchedMedia: [],
        missingRetainedMediaKeys: [],
      }),
    ).toEqual([]);
  });

  it("reports every legacy, remaining and stale fact in order", () => {
    const refusals = postApplyRefusals({
      remainingLegacyIds: [{ table: "collections", id: legacyCatalogue }],
      missingNewIds: [{ table: "collections", id: "743b2238c8" }],
      remainingOldIds: [{ table: "artworks", id: legacyArtwork }],
      staleReferences: [
        {
          table: "selection_works",
          column: "artworkId",
          id: legacyArtwork,
        },
      ],
      missingMediaKeys: [],
      mismatchedMedia: [],
      missingRetainedMediaKeys: [],
    });

    expect(refusals).toEqual([
      `collections: legacy id "${legacyCatalogue}" is still present`,
      'collections: renamed id "743b2238c8" is missing',
      `artworks: old id "${legacyArtwork}" is still present`,
      `selection_works.artworkId: "${legacyArtwork}" does not name an existing parent`,
    ]);
  });

  it("reports missing, mismatched and vanished media", () => {
    const refusals = postApplyRefusals({
      remainingLegacyIds: [],
      missingNewIds: [],
      remainingOldIds: [],
      staleReferences: [],
      missingMediaKeys: ["artworks/n/c/a/photos/e_medium.webp"],
      mismatchedMedia: [
        {
          key: "artworks/n/c/a/photos/e_original.jpg",
          expectedSize: 42,
          actualSize: 41,
        },
      ],
      missingRetainedMediaKeys: ["artworks/n/legacy/a/photos/e_original.jpg"],
    });

    expect(refusals).toEqual([
      'media: copied object "artworks/n/c/a/photos/e_medium.webp" is missing',
      'media: copied object "artworks/n/c/a/photos/e_original.jpg" is 41 bytes, expected 42',
      'media: retained old object "artworks/n/legacy/a/photos/e_original.jpg" is missing',
    ]);
  });
});
