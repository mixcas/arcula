import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Server rendering inherits two Mantine defects below this release:
// SegmentedControl called Math.random() while rendering, fixed in 9.7.1
// (https://github.com/mantinedev/mantine/releases/tag/9.7.1), and AppShell
// rebuilt its context value after mounting, fixed in 9.7.4
// (https://github.com/mantinedev/mantine/releases/tag/9.7.4). A lower package
// silently breaks hydrated pages, so the floor is a correctness floor.
const SERVER_RENDERING_FLOOR = [9, 7, 4] as const;

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  readFileSync(new URL("../../apps/web/package.json", import.meta.url), "utf8"),
) as Manifest;

const declared = Object.entries({
  ...manifest.dependencies,
  ...manifest.devDependencies,
}).filter(([name]) => name.startsWith("@mantine/"));

const minimum = (spec: string): [number, number, number] => {
  const match = /^\^?(\d+)\.(\d+)\.(\d+)$/.exec(spec);
  if (!match) {
    throw new Error(`Cannot read a floor from the Mantine spec "${spec}"`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

const compare = (left: readonly number[], right: readonly number[]): number => {
  for (let index = 0; index < right.length; index += 1) {
    const difference = left[index] - right[index];
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
};

describe("the web app's Mantine dependencies", () => {
  it("moves every package to one release", () => {
    const releases = new Set(declared.map(([, spec]) => spec));
    expect(
      [...releases],
      `Mantine packages split across ${[...releases].join(", ")}`,
    ).toHaveLength(1);
  });

  it("declares a floor at or above the server-rendering fixes", () => {
    for (const [name, spec] of declared) {
      expect(
        compare(minimum(spec), SERVER_RENDERING_FLOOR),
        `${name} is on ${spec}, below ${SERVER_RENDERING_FLOOR.join(".")}`,
      ).toBeGreaterThanOrEqual(0);
    }
  });
});
