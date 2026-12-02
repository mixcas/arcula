import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCT_NAME } from "@arcula/shared";
import { describe, expect, it } from "vitest";

/**
 * Two files carry the product name that TypeScript cannot reach: the static
 * shell Vite serves before any React exists, and the manifest the browser reads
 * when the app is installed. They spell the name literally, so this is what
 * keeps them from being the only two places left with the old one.
 *
 * It reads the real files rather than fixtures: the invariant is about this
 * repository, not about a function.
 */
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(repositoryRoot, path), "utf8");

describe("the name the browser and the OS read", () => {
  it("titles and describes the page with the accented name", () => {
    const html = read("apps/web/index.html");

    expect(html).toContain(`<title>${PRODUCT_NAME}</title>`);
    expect(html).toContain(
      `content="${PRODUCT_NAME} - Art Catalogue Management"`,
    );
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
