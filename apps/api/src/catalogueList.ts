// The signed-in catalogue list, as one module: the route that serves it and
// the MCP `list_catalogues` tool both read it, so the two cannot answer
// different memberships or different roles.
//
// The query lives here rather than in the route for one reason: the tool layer
// has no Hono Context, and handing it the route's SQL would be a second
// authorization verdict to keep in step. `catalogueScope.ts` is the filter —
// owned OR collaborated on, deleted excluded — and this module is the one
// caller that adds the owner's display name to a shared row.

import { asc, eq } from "drizzle-orm";
import {
  catalogueCollaborators as catalogueCollaboratorsTable,
  catalogues as cataloguesTable,
  user as userTable,
} from "@arcula/db";
import type { CatalogueDashboardRead } from "@arcula/shared";
import { catalogueCoverUrls } from "./catalogueCovers";
import { catalogueArtworkCounts } from "./catalogueCounts";
import { collaboratorJoin, readableCataloguesWhere } from "./catalogueScope";
import { db } from "./db";
import { displayName, serializeCatalogue } from "./serialize";

/**
 * Every live catalogue the account owns or collaborates on, name-ordered, each
 * row carrying the caller's `role` — and, on a shared row, the owner's display
 * name — plus the live Artwork count and derived cover URL the dashboard cards
 * render.
 *
 * At most three queries, whatever the number of rows: the catalogue read (one
 * query, so the two membership halves share one collation and a stray
 * membership row for the owner cannot list the catalogue twice), then one
 * grouped count over every returned id and one ordered cover read over the same
 * ids. Nothing is counted or fetched per card.
 */
export async function listReadableCatalogues(
  userId: string,
): Promise<CatalogueDashboardRead[]> {
  const rows = await db
    .select({
      catalogue: cataloguesTable,
      ownerName: userTable.name,
      ownerEmail: userTable.email,
    })
    .from(cataloguesTable)
    .innerJoin(userTable, eq(userTable.id, cataloguesTable.userId))
    .leftJoin(catalogueCollaboratorsTable, collaboratorJoin(userId))
    .where(readableCataloguesWhere(userId))
    .orderBy(asc(cataloguesTable.name));

  const catalogues = rows.map(({ catalogue }) => catalogue);
  const [artworkCounts, coverUrls] = await Promise.all([
    catalogueArtworkCounts(catalogues.map((catalogue) => catalogue.id)),
    catalogueCoverUrls(catalogues),
  ]);

  return rows.map(({ catalogue, ownerName, ownerEmail }) => {
    const document =
      catalogue.userId === userId
        ? serializeCatalogue(catalogue, {
            role: "owner",
            audience: "member",
          })
        : // The glossary's "the owner's display name, falling back to email":
          // an account with no usable name is named by its address.
          serializeCatalogue(catalogue, {
            role: "collaborator",
            ownerName: displayName(ownerName, ownerEmail),
            audience: "member",
          });
    const coverUrl = coverUrls.get(catalogue.id);
    return {
      ...document,
      artworkCount: artworkCounts.get(catalogue.id) ?? 0,
      // A catalogue with no live photo has no key at all; the card reads that
      // as its monogram fallback.
      ...(coverUrl === undefined ? {} : { coverUrl }),
    };
  });
}
