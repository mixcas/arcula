// The tool declaration: what the registry holds and what the transport
// advertises, with no MCP type in it.
//
// It lives apart from the dispatcher so the import graph stays acyclic: a
// tool group imports `defineTool` here, the registry imports the group, and
// the dispatcher imports the registry. Keeping `defineTool` beside
// `dispatchTool` would make every group reach back into a module that is still
// evaluating.

import { z } from "zod";

/** One tool: an argument schema, prompt text, and the call. `call` receives
 *  the parsed arguments and the verified user id — never a token, a request
 *  or a Hono Context. */
export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Prompt text. Reviewed like UI copy: it says Catalogue and Artwork, never
   *  the retired `collection`, and it carries the rules a schema cannot. */
  description: string;
  inputSchema: S;
  /** Whether the call writes. A write spends the account's allowance before
   *  it runs; a read is never metered. */
  write?: boolean;
  call: (args: z.output<S>, userId: string) => Promise<unknown>;
}

/** A tool as the registry holds it, with its argument type erased: the
 *  registry is a heterogeneous list, and the dispatcher validates before it
 *  calls, so nothing is inferred from the element type. */
export type AnyToolDefinition = ToolDefinition;

/**
 * A tool's answer that carries image bytes, with a caption: the per-request
 * transport turns it into an image content block and a text block beside it.
 *
 * It is the seam's own vocabulary, not MCP's: a tool returns bytes and a
 * content type, the dispatcher and the tool schema stay image-agnostic, and
 * only `server.ts` knows how the protocol spells an image. The bytes are
 * base64 because that is the form a JSON result can carry — the transport
 * would encode them anyway, but doing it here keeps the seam a plain value a
 * test can assert.
 */
export interface ImageResult {
  kind: "image";
  /** The image bytes, base64-encoded. */
  data: string;
  /** The bytes' media type, e.g. `image/webp`. */
  mimeType: string;
  /** What the agent is looking at, so the picture is not context-free. */
  caption: string;
}

/**
 * Whether a tool's answer is an image. Checks the payload too, so an ordinary
 * record that happens to carry `kind: "image"` at its top level cannot be
 * mistaken for one.
 */
export const isImageResult = (value: unknown): value is ImageResult => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ImageResult>;
  return (
    candidate.kind === "image" &&
    typeof candidate.data === "string" &&
    typeof candidate.mimeType === "string" &&
    typeof candidate.caption === "string"
  );
};

/**
 * Declare a tool so its `call` sees the schema's own argument type.
 *
 * The one cast is here: a `ToolDefinition` whose arguments are narrower than
 * the erased list element is sound only because `dispatchTool` parses the
 * arguments through that same schema before calling. Keeping the cast in one
 * constructor is what stops it spreading through the registry.
 */
export const defineTool = <S extends z.ZodObject>(
  tool: ToolDefinition<S>,
): AnyToolDefinition => tool;
