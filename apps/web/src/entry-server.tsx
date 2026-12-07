import { renderToString } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
} from "react-router-dom";

import {
  coreSessionUser,
  type ApiTransport,
  type ClientAssets,
  type CoreSessionUser,
} from "./appBootstrap";
import { AppTree } from "./AppTree";
import { routes } from "./routes";
import { errorPageHeaders, renderErrorPage } from "./server/errorPage";

export type { ApiTransport, ClientAssets, CoreSessionUser };

/**
 * Everything the host knows that the renderer needs.
 *
 * The web package never imports the API package: `transport` is the host's
 * read path (the Lambda's in-process Hono app, or development's HTTP proxy),
 * and `session` is the core user the host already resolved. New hosts add no
 * branches to the renderer — they supply the same inputs.
 */
export interface RenderPageInput {
  /** The request address, absolute or relative to `origin`. */
  url: string;
  /** The request's `Cookie` header. Loaders receive it through `transport`. */
  cookies: string;
  /** The core user, or `null` for an anonymous request. */
  session: CoreSessionUser | null;
  /** The configured canonical origin (`CLIENT_ORIGIN`). */
  origin: string;
  /** The client build's script and stylesheet URLs. */
  assets: ClientAssets;
  /** The loader transport for this request. */
  transport: ApiTransport;
}

/**
 * What the host answers. `html` is `null` only for a redirect, whose target is
 * in `Location`; a rendered document always starts with `<!doctype html>`.
 */
export interface RenderResult {
  html: string | null;
  status: number;
  headers: Record<string, string | string[]>;
}

const DOCUMENT_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  // The header renders the member's session and a grant changes the body, so
  // no rendered page is shared-cached (ADR-0020).
  "Cache-Control": "private, no-cache",
} as const;

const headerName = (name: string): string =>
  name.replace(/(^|-)([a-z])/g, (_, prefix: string, letter: string) => {
    return `${prefix}${letter.toUpperCase()}`;
  });

/**
 * Remove the image preloads React 19 adds while rendering on the server.
 *
 * The server promotes up to ten `<img>` elements into `<link rel="preload"
 * as="image">` in `<head>`; the client renderer does not render those links.
 * Because the whole document is the hydration root, the extra head nodes would
 * make the client disagree with the server and regenerate the page. The
 * document's own links (icons, fonts, styles) are unaffected, and an image
 * still loads normally from its `<img>`.
 */
const stripAutomaticImagePreloads = (html: string): string =>
  html.replace(
    /<link\b(?=[^>]*\brel="preload")(?=[^>]*\bas="image")[^>]*>/g,
    "",
  );

/** Copy a redirect's response headers onto the render result. */
const headersOf = (response: Response): Record<string, string | string[]> => {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    headers[headerName(key)] = value;
  });
  return headers;
};

/**
 * Render one page. Throwing is the caller's problem; `render` is the stable
 * entry and turns a throw into the brand error page.
 */
const renderDocument = async (
  input: RenderPageInput,
): Promise<RenderResult> => {
  const handler = createStaticHandler(routes);
  const request = new Request(new URL(input.url, input.origin), {
    headers: input.cookies === "" ? undefined : { cookie: input.cookies },
  });
  const context = await handler.query(request, {
    requestContext: { transport: input.transport },
  });

  if (context instanceof Response) {
    return {
      html: null,
      status: context.status,
      headers: headersOf(context),
    };
  }

  const router = createStaticRouter(handler.dataRoutes, context);
  // The static router's own hydration script would sit in the body and make
  // the hydrated tree disagree with the server about what follows it. The
  // route data travels in the bootstrap script instead, and the browser
  // router reads it from there.
  const bootstrap = {
    origin: input.origin,
    session: coreSessionUser(input.session),
    assets: input.assets,
    router: {
      loaderData: context.loaderData,
      actionData: context.actionData,
      errors: context.errors,
    },
  };

  const html =
    "<!doctype html>\n" +
    stripAutomaticImagePreloads(
      renderToString(
        <AppTree bootstrap={bootstrap}>
          <StaticRouterProvider
            router={router}
            context={context}
            hydrate={false}
          />
        </AppTree>,
      ),
    );

  return {
    html,
    status: context.statusCode ?? 200,
    headers: { ...DOCUMENT_HEADERS },
  };
};

/**
 * The stable render seam.
 *
 * Both hosts call this: the Vite dev middleware in development and the Lambda
 * in production. A render failure answers the hardcoded brand page rather than
 * a blank document or a stack trace; the error itself is logged for the
 * operator and never reaches the page.
 */
export const render = async (input: RenderPageInput): Promise<RenderResult> => {
  try {
    return await renderDocument(input);
  } catch (error) {
    console.error("Page render failed:", error);
    return {
      html: renderErrorPage(),
      status: 500,
      headers: { ...errorPageHeaders },
    };
  }
};
