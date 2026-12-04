import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupRefusal,
  copyVerificationRefusal,
  planLegacyRename,
  postApplyRefusals,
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

  it("accepts a non-empty file", () => {
    const path = join(dir, "backup.dump");
    writeFileSync(path, "-- a database backup\n");
    expect(backupRefusal(path)).toBeNull();
  });
});

describe("copyVerificationRefusal", () => {
  const source = { contentLength: 42, contentType: "image/jpeg" };

  it("passes when size and content type match", () => {
    expect(copyVerificationRefusal(source, { ...source })).toBeNull();
  });

  it("refuses a size mismatch", () => {
    expect(
      copyVerificationRefusal(source, {
        contentLength: 41,
        contentType: source.contentType,
      }),
    ).toMatch(/size/);
  });

  it("refuses a content-type mismatch", () => {
    expect(
      copyVerificationRefusal(source, {
        contentLength: source.contentLength,
        contentType: "image/png",
      }),
    ).toMatch(/content type/);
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
