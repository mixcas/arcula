import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCT_NAME } from "@arcula/shared";
import { describe, expect, it } from "vitest";

/**
 * Two places carry the product name that TypeScript cannot derive from the
 * brand constant: the landing page's written title and description, and the
 * manifest the browser reads when the app is installed. They spell the name
 * literally, so this is what keeps them from being the only two places left
 * with the old one.
 *
 * It reads the real files rather than fixtures: the invariant is about this
 * repository, not about a function. The old static shell is gone; the landing
 * content is the browser-read title now.
 */
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(repositoryRoot, path), "utf8");

describe("the name the browser and the OS read", () => {
  it("titles and describes the landing page with the accented name", () => {
    const content = read("apps/web/src/components/landing/content.ts");

    expect(content).toContain(
      `title: "${PRODUCT_NAME} — Art catalogue management"`,
    );
    expect(content).toContain(`${PRODUCT_NAME} is catalogue management`);
  });

  it("names the installed app with the accented name", () => {
    const manifest = JSON.parse(read("apps/web/public/manifest.json")) as {
      name: string;
      short_name: string;
    };

    expect(manifest.short_name).toBe(PRODUCT_NAME);
    expect(manifest.name).toBe(`${PRODUCT_NAME} Art Catalogue Management`);
  });
});
