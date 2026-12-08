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
import { catalogueArtworkCounts } from "./catalogueCounts";
import { collaboratorJoin, readableCataloguesWhere } from "./catalogueScope";
import { db } from "./db";
import { displayName, serializeCatalogue } from "./serialize";

/**
 * Every live catalogue the account owns or collaborates on, name-ordered, each
 * row carrying the caller's `role` — and, on a shared row, the owner's display
 * name — plus the live Artwork count the dashboard cards render.
 *
 * At most two queries, whatever the number of rows: the catalogue read (one
 * query, so the two membership halves share one collation and a stray
 * membership row for the owner cannot list the catalogue twice), then one
 * grouped count over every returned id. Nothing is counted per card.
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

  const artworkCounts = await catalogueArtworkCounts(
    rows.map(({ catalogue }) => catalogue.id),
  );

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
    return {
      ...document,
      artworkCount: artworkCounts.get(catalogue.id) ?? 0,
    };
  });
}
