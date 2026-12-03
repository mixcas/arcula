// The staged-media routes:
//
//   POST   …/photos/stage       — a declaration → a presigned upload target
//   POST   …/photos/process     — { entryId } → the original's metadata + variants
//   DELETE …/photos/{entryId}   — discard a staged entry
//   … and the same three under /documents
//
// The bodies live in the media cores (`../artworkMedia.ts`): the route parses
// the request, calls the core and answers the same JSON. Membership, the
// declaration guard and the staging pipeline are behind those cores, so the
// agent surface's photo tools share one verdict and one pipeline rather than
// replaying this file.
//
// `requireSession` stays here: a session is a wire question, and the core's
// caller is a verified user id.

import { mediaPresignRequestSchema } from "@arcula/shared";
import { Hono } from "hono";
import {
  discardMediaFor,
  processMediaFor,
  stageMediaFor,
} from "../artworkMedia";
import { ApiError } from "../errors";
import { param, parseBody } from "../http";
import {
  POPULATIONS,
  POPULATION_KINDS,
  type PopulationKind,
} from "../media/populations";
import { requireSession } from "../session";

/** A validation failure with the failed fields, per the error envelope. */
function invalid(message: string, fields?: Record<string, string>) {
  return new ApiError("validation", message, fields ? { fields } : undefined);
}

function buildMediaRoutes(kind: PopulationKind): Hono {
  const pop = POPULATIONS[kind];
  const r = new Hono();

  // requireSession is attached per route, NOT via `use("*")`: this sub-app
  // is mounted at /api/v1, and a sub-app `use("*")` is re-registered on the
  // parent as /api/v1/* — which would 401 every anonymous /api/v1 request
  // (the public reads) the moment this app is mounted.
  //
  // There is no body limit any more: the route reads a JSON declaration, and
  // the bytes go straight to storage. The declared size is capped by the
  // shared guard, and the stored length by process.

  // ------------------------------------------------------------------
  // Stage: presign
  // ------------------------------------------------------------------
  r.post(`/${pop.population}/stage`, requireSession, async (c) => {
    const declaration = await parseBody(c, mediaPresignRequestSchema);
    const answer = await stageMediaFor(
      c.get("user").id,
      param(c, "catalogueId"),
      param(c, "artworkId"),
      declaration,
      kind,
    );
    return c.json(answer);
  });

  // ------------------------------------------------------------------
  // Process: the authoritative check
  // ------------------------------------------------------------------
  r.post(`/${pop.population}/process`, requireSession, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw invalid("Invalid JSON body");
    }
    const entryId = (raw as { entryId?: unknown })?.entryId;
    if (typeof entryId !== "string") {
      throw invalid("A valid entryId is required", { entryId: "required" });
    }

    const answer = await processMediaFor(
      c.get("user").id,
      param(c, "catalogueId"),
      param(c, "artworkId"),
      entryId,
      kind,
    );
    return c.json(answer);
  });

  // ------------------------------------------------------------------
  // Discard
  // ------------------------------------------------------------------
  r.delete(`/${pop.population}/:entryId`, requireSession, async (c) => {
    const answer = await discardMediaFor(
      c.get("user").id,
      param(c, "catalogueId"),
      param(c, "artworkId"),
      param(c, "entryId"),
    );
    return c.json(answer);
  });

  return r;
}

/** The media routes, mounted at `/api/v1` (paths carry their own segments). */
export const artworkMediaRoutes = new Hono();

for (const kind of POPULATION_KINDS) {
  const routes = buildMediaRoutes(kind);
  const path = "/catalogues/:catalogueId/artworks/:artworkId";
  artworkMediaRoutes.route(path, routes);
}
