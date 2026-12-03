// The outbound OpenRouter seam.
//
// One narrow transport (`Complete`) and one real implementation. The worker
// takes the transport as a dependency, so the API suite can prove the chunk
// boundaries, the repair retry and the backoff against a fake while every
// other part — the job row, staging, merge — stays real (the same shape
// `email/provider.ts` established for Resend).
//
// `createOpenRouter` is the only code that knows the endpoint or the wire
// body. It reads no environment: `env.ts` is the one reader, and the worker
// passes the key here.

/**
 * One part of a multimodal user message. OpenRouter (and OpenAI's chat
 * completions) takes an array of parts for vision: text and `image_url`
 * entries interleaved in order, an image being a data URL.
 */
export type CompletionContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface CompletionMessage {
  role: "system" | "user" | "assistant";
  content: string | CompletionContentPart[];
}

/**
 * One model call. The request names its own model and the JSON-mode
 * envelope, so a test can assert what was sent without reaching inside the
 * transport.
 */
export interface CompletionRequest {
  model: string;
  messages: CompletionMessage[];
  reasoning_effort?: string;
  response_format?: { type: "json_object" };
}

export interface Completion {
  content: string;
}

export type Complete = (request: CompletionRequest) => Promise<Completion>;

/** A non-2xx answer, with the status the retry policy branches on. */
export class OpenRouterError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OpenRouterError";
  }
}

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

/** The one real transport: a POST with a bearer key and a JSON answer. */
export function createOpenRouter(
  apiKey: string,
  doFetch: typeof fetch = fetch,
): Complete {
  return async (request) => {
    const response = await doFetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      // The body is prose for us, never for the member: the worker branches
      // on the status alone.
      const detail = await response.text().catch(() => "");
      throw new OpenRouterError(
        response.status,
        `OpenRouter answered ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
      );
    }

    const body = (await response.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim() === "") {
      throw new OpenRouterError(
        response.status,
        "OpenRouter answered without message content",
      );
    }
    return { content };
  };
}
