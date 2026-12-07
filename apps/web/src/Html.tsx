import React, { type ReactNode } from "react";
import { ColorSchemeScript, mantineHtmlProps } from "@mantine/core";

import type { AppBootstrap } from "./appBootstrap";
import { APP_BOOTSTRAP_GLOBAL } from "./appBootstrap";

/**
 * The page wrapper: the one element tree that starts at `<html>`.
 *
 * It replaces `index.html` and owns every static tag the shell used to carry —
 * charset, viewport, icons, manifest, fonts, theme colour, Mantine's colour
 * scheme script and HTML props, the no-script message, the bootstrapped
 * origin/session/assets and the client entry. A page's `PageHead` owns the
 * title, description and Open Graph tags; this component renders none of them.
 *
 * The server renders this and the browser hydrates the same tree, so there is
 * no `#root` mount and no second source for the static head.
 */
const Html: React.FC<{ bootstrap: AppBootstrap; children: ReactNode }> = ({
  bootstrap,
  children,
}) => {
  const serialised = JSON.stringify(bootstrap)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#000000" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/favicon-32.png"
        />
        <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="/apple-touch-icon.png"
        />
        <link rel="manifest" href="/manifest.json" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Darker+Grotesque:wght@300..900&family=Syne:wght@800&display=swap"
          rel="stylesheet"
        />

        {/* Mantine sets the colour scheme before paint from localStorage and
            the system preference; the provider's default must stay in step. */}
        <ColorSchemeScript />

        {/* In development the Vite client and React Refresh preamble are part
            of the tree, not injected by `transformIndexHtml`: an injected head
            node would be absent from the client render, and the full-document
            hydration root would treat it as a mismatch. Both sides render
            this block, so the server HTML and the first client render agree.
            The host's `devScripts` flag is false for a deploy. */}
        {bootstrap.assets.devScripts ? (
          <>
            <script
              type="module"
              dangerouslySetInnerHTML={{
                __html: `import { injectIntoGlobalHook } from "/@react-refresh";
injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;`,
              }}
            />
            <script type="module" src="/@vite/client" />
          </>
        ) : null}

        {bootstrap.assets.styles.map((href) => (
          <link key={href} rel="stylesheet" href={href} />
        ))}

        {/* The one place the page is told its configured origin and session.
            The token is not part of this object; see `appBootstrap.ts`. */}
        <script
          data-arcula-bootstrap
          dangerouslySetInnerHTML={{
            __html: `window.${APP_BOOTSTRAP_GLOBAL}=${serialised};`,
          }}
        />
      </head>
      <body>
        <noscript>You need to enable JavaScript to run this app.</noscript>
        {children}
        {bootstrap.assets.scripts.map((src) => (
          <script key={src} type="module" src={src} />
        ))}
      </body>
    </html>
  );
};

export default Html;
