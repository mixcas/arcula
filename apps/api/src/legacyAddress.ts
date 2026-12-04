/**
 * The pre-SPA redirect for legacy page addresses.
 *
 * A Catalogue or Artwork created before the short-id mint carries a 32-hex id
 * in its page address. After the one-off production rename its row id is the
 * first ten characters of that id, so an old address is rewritten to the same
 * path with each legacy-shaped id segment shortened. The redirect runs here,
 * server-side and before the SPA, so a cached client bundle never asks the API
 * for a retired id.
 *
 * The rewrite is deliberately conservative:
 *
 *  - Only `GET`/`HEAD` on `/catalogue/...` and `/manage/catalogue/...` page
 *    shapes are considered. Selection ids, PDF job ids, `artwork/add` and
 *    settings tabs live at other positions and are never rewritten.
 *  - A segment is only legacy-shaped when `parseId` recovers exactly 32
 *    lowercase hex characters, so a current short address is untouched.
 *  - A 308 is answered only when EVERY legacy-shaped segment's derived short id
 *    already names a row. Before the production rename the target does not
 *    exist, so the old address keeps working; a partial match falls through
 *    unchanged rather than redirecting to a half-fixed dead address.
 *
 * The slug and query string survive. No access check happens here: the target
 * page performs the same one it always did, so shortening an id cannot change
 * visibility.
 */
import { eq } from "drizzle-orm";
import type { Context, Next } from "hono";
import { artworks, catalogues } from "@arcula/db";
import { isLegacyId, parseId, shortIdFromLegacy } from "@arcula/shared";
import { db } from "./db";

type Entity = "catalogue" | "artwork";

interface AddressPosition {
  index: number;
  entity: Entity;
}

interface LegacySegment extends AddressPosition {
  shortId: string;
}

/**
 * The id-bearing segment positions of the page shapes this feature recognises.
 *
 * `apps/web/src/App.tsx` owns these route shapes; this list must stay in step
 * with that router. Public pages have three shapes; manage pages share the
 * Catalogue at index 2 at every depth and add the Artwork at index 4 only on
 * the edit shape. Every other position is a literal, a tab, a selection id or
 * a job id.
 */
function addressPositions(segments: string[]): AddressPosition[] {
  if (segments[0] === "manage") {
    if (segments[1] !== "catalogue" || segments.length < 3) return [];
    const positions: AddressPosition[] = [{ index: 2, entity: "catalogue" }];
    if (segments.length >= 5 && segments[3] === "artwork") {
      positions.push({ index: 4, entity: "artwork" });
    }
    return positions;
  }

  if (segments[0] !== "catalogue") return [];
  const catalogue: AddressPosition = { index: 1, entity: "catalogue" };
  if (segments.length === 2) return [catalogue];
  if (segments.length === 3 && segments[2] === "pdf") return [catalogue];
  if (segments.length === 4 && segments[2] === "artwork") {
    return [catalogue, { index: 3, entity: "artwork" }];
  }
  return [];
}

/**
 * Whether a row already carries `id` — the rename target, not the old id.
 *
 * An Artwork target only counts when it belongs to the Catalogue the same path
 * names. Existence alone could redirect to a same-id Artwork under a different
 * Catalogue, which would turn one old address into another page's address.
 */
async function targetExists(
  entity: Entity,
  id: string,
  catalogueId: string | null,
): Promise<boolean> {
  if (entity === "catalogue") {
    const [row] = await db
      .select({ id: catalogues.id })
      .from(catalogues)
      .where(eq(catalogues.id, id))
      .limit(1);
    return row !== undefined;
  }

  if (catalogueId === null) return false;
  const [row] = await db
    .select({
      id: artworks.id,
      catalogueId: artworks.catalogueId,
    })
    .from(artworks)
    .where(eq(artworks.id, id))
    .limit(1);
  return row !== undefined && row.catalogueId === catalogueId;
}

/** Replace only the id part of a `{slug}-{id}` segment, preserving the slug. */
function shortenSegment(segment: string, shortId: string): string {
  const cut = segment.lastIndexOf("-");
  return cut === -1 ? shortId : `${segment.slice(0, cut + 1)}${shortId}`;
}

export const legacyAddressMiddleware = async (c: Context, next: Next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    await next();
    return;
  }

  const segments = c.req.path.split("/").filter(Boolean);
  const positions = addressPositions(segments);
  const legacy: LegacySegment[] = [];

  for (const { index, entity } of positions) {
    const segment = segments[index];
    if (segment === undefined) continue;
    const id = parseId(segment);
    if (!isLegacyId(id)) continue;
    legacy.push({ index, entity, shortId: shortIdFromLegacy(id) });
  }

  if (legacy.length === 0) {
    await next();
    return;
  }

  // The Catalogue id this path names, whether that segment is legacy-shaped or
  // already short. The Artwork target must belong to it.
  const cataloguePosition = positions.find(
    ({ entity }) => entity === "catalogue",
  );
  const catalogueId =
    cataloguePosition === undefined
      ? null
      : (() => {
          const id = parseId(segments[cataloguePosition.index] ?? "");
          return isLegacyId(id) ? shortIdFromLegacy(id) : id;
        })();

  const targets = await Promise.all(
    legacy.map(({ entity, shortId }) =>
      targetExists(entity, shortId, catalogueId),
    ),
  );
  if (!targets.every(Boolean)) {
    await next();
    return;
  }

  const rewritten = [...segments];
  for (const { index, shortId } of legacy) {
    rewritten[index] = shortenSegment(rewritten[index], shortId);
  }

  const search = new URL(c.req.url).search;
  return c.redirect(`/${rewritten.join("/")}${search}`, 308);
};
