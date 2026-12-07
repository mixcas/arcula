import React from "react";
import { PRODUCT_NAME } from "@arcula/shared";

import { usePageOrigin } from "./pageOrigin";

/** The Open Graph type a page may declare; the contract allows these two. */
export type PageOpenGraphType = "website" | "article";

/** Where a page's Open Graph URL points, as the canonical path it renders. */
export interface PageOpenGraph {
  type: PageOpenGraphType;
  /** The canonical app path, already built from the loaded document. */
  path: string;
}

/**
 * What a page's head renders. A `null` title is the brand alone: the document
 * has not loaded, or the read is private, missing or failed, so nothing is
 * named and no description or Open Graph set is published.
 */
export interface PageMeta {
  title: string | null;
  description?: string;
  og?: PageOpenGraph;
}

/** Join the configured origin and a canonical path without a double slash. */
const absoluteUrl = (origin: string, path: string): string => {
  const base = origin.replace(/\/+$/, "");
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
};

/**
 * The app's one page head.
 *
 * React 19 hoists `<title>` and `<meta>` from the component tree into the
 * document's head, so a page renders this and the server and the hydrated
 * client agree on the tags. The title is always present — the brand when the
 * page has no name yet — and the description and Open Graph set are rendered
 * only when the page supplies them (and, for the description, only when it has
 * words). The origin comes from the render context, never from the address
 * bar; see `pageOrigin.tsx`.
 */
const PageHead: React.FC<PageMeta> = ({ title, description, og }) => {
  const origin = usePageOrigin();
  const fullTitle = title ?? PRODUCT_NAME;
  const described = description?.trim() || undefined;

  return (
    <>
      <title>{fullTitle}</title>
      {described ? <meta name="description" content={described} /> : null}
      {og ? (
        <>
          <meta property="og:title" content={fullTitle} />
          {described ? (
            <meta property="og:description" content={described} />
          ) : null}
          <meta property="og:url" content={absoluteUrl(origin, og.path)} />
          <meta property="og:type" content={og.type} />
        </>
      ) : null}
    </>
  );
};

export default PageHead;
