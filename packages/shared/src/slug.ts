/**
 * Readable route params for catalogues and artworks.
 *
 * Routes carry a `{urlizedName}-{id}` segment, while the stored id is a bare
 * string on its own. These helpers are the one place that knows how the two
 * relate, so no caller has to reason about it.
 */

/**
 * Where the readable name ends and the id begins.
 *
 * A urlized name always contains at least one hyphen, and ids are minted
 * hyphen-free on both sides that matter — the API for the rows it owns and the
 * client for the artwork id the Add page supplies — so the last hyphen is the
 * boundary, and the cut can never land inside the id.
 *
 * This invariant is load-bearing, not stylistic: an id that contained a
 * hyphen would put the cut inside the id itself.
 */
const lastHyphen = (param: string): number => param.lastIndexOf("-");

/**
 * Recover the document id from a route param.
 *
 * A param with no hyphen is already a bare id and comes back unchanged.
 *
 * Callers pass a single path segment, so this never sees the surrounding path.
 * The catalogue and artwork segments of a nested route are therefore parsed
 * independently of one another.
 */
export const parseId = (param: string): string => {
  const cut = lastHyphen(param);
  return cut === -1 ? param : param.slice(cut + 1);
};

/**
 * The readable name at the front of a route segment, or null for a bare id.
 *
 * This is the other side of `docSlug`: `catalogueSlug("Flores Solares", id)`
 * produces `flores-solares-{id}`, and this returns `flores-solares`. The
 * caller owns what the name becomes on screen — its fallback word and its
 * capitalisation — because a route segment is not a stored name.
 */
export const parseSlugName = (param: string): string | null => {
  const cut = lastHyphen(param);
  if (cut <= 0) {
    return null;
  }
  const name = param.slice(0, cut).trim();
  return name || null;
};

/**
 * Accents dropped, lowercase, runs of non-alphanumerics collapsed to "-",
 * hyphens trimmed.
 *
 * The accents go first (NFD, combining marks removed), so "Colección Árcula"
 * reads `coleccion-arcula` rather than `colecci-n-rcula`: the letter stays and
 * only its mark is lost.
 */
export const urlizeName = (name: string): string =>
  name
    .trim()
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

/**
 * The `{urlizedName}-{id}` route param for a document.
 *
 * `fallback` supplies the readable segment for a name with nothing urlizable in
 * it ("收藏", "!!!"), which would otherwise produce a leading hyphen. Only the
 * id is ever used for a lookup, so that segment is free to be purely cosmetic
 * — and because the param ends in the id, two documents may share a name
 * without colliding.
 */
const docSlug = (name: string, id: string, fallback: string): string =>
  `${urlizeName(name) || fallback}-${id}`;

/**
 * The `:catalogueId` route param for a catalogue.
 *
 * The fallback segment is `"catalogue"`, the URL word the web's routes carry:
 * a catalogue whose name has nothing urlizable in it still produces a
 * well-formed `catalogue-{id}` segment rather than a leading hyphen.
 */
export const catalogueSlug = (name: string, id: string): string =>
  docSlug(name, id, "catalogue");

/** The `:artworkId` route param for an artwork, which is named by its title. */
export const artworkSlug = (title: string, id: string): string =>
  docSlug(title, id, "artwork");

/**
 * The `:selectionId` route param for a Selection, which is named by its own
 * name — never the source Catalogue's. A rename changes the address and
 * nothing the server looks up.
 */
export const selectionSlug = (name: string, id: string): string =>
  docSlug(name, id, "selection");
