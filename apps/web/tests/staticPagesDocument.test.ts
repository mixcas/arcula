// The static-flow pages at the server-document seam: manage, auth, invitation
// and consent have no loader, so the first response is their frame and their
// fallback head. This is the #461 regression — before it, only the landing and
// the public routes were rendered through the real entry — so it pins a
// complete document, one contract title (the document's name when it is known,
// the fallback while it is not), status and the page cache contract.
import { describe, expect, it } from "vitest";

import { render, type ApiTransport } from "@/entry-server";
import { PRODUCT_NAME } from "@arcula/shared";

import { DOCUMENT_ASSETS, DOCUMENT_ORIGIN, titles } from "./helpers/publicApi";

/** These routes issue no loader read; reaching the transport is a failure. */
const unusedTransport: ApiTransport = () => {
  throw new Error("a static-flow page reached the loader transport");
};

interface Case {
  url: string;
  title: string;
}

const CASES: Case[] = [
  { url: "/manage", title: `My catalogues — ${PRODUCT_NAME}` },
  { url: "/login", title: `Log in — ${PRODUCT_NAME}` },
  { url: "/signup", title: `Create your account — ${PRODUCT_NAME}` },
  {
    url: "/reset-password/a-reset-token",
    title: `Set a new password — ${PRODUCT_NAME}`,
  },
  { url: "/consent", title: `Connect an app — ${PRODUCT_NAME}` },
  { url: "/invite/an-invite-token", title: `Invitation — ${PRODUCT_NAME}` },
];

const renderPage = (url: string) =>
  render({
    url,
    cookies: "",
    session: null,
    origin: DOCUMENT_ORIGIN,
    assets: DOCUMENT_ASSETS,
    transport: unusedTransport,
  });

describe("the static-flow documents", () => {
  for (const { url, title } of CASES) {
    it(`renders ${url} as a complete document with its fallback title`, async () => {
      const result = await renderPage(url);

      expect(result.status).toBe(200);
      expect(result.headers["Cache-Control"]).toBe("private, no-cache");
      expect(result.html).not.toBeNull();
      expect(result.html).toMatch(/^<!doctype html>/i);
      expect(result.html).toContain('<html lang="en"');
      expect(result.html).toContain("<head>");
      expect(result.html).toContain("<body>");
      expect(titles(result.html!)).toEqual([title]);
    });
  }
});
