// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it } from "vitest";

import Progress from "@/components/Progress";

/**
 * The wrapper's drawn value, observed only through the `progressbar` role and
 * its `aria-valuenow`: the bar never draws below 10%, never past 100%, and a
 * non-finite value falls back to the floor instead of an invalid width. These
 * are the wrapper's whole contract; how Mantine paints the section is its own
 * business.
 */
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Mantine resolves its colour scheme through `matchMedia`, which jsdom has no
// implementation of. Answering `true` only for the empty query is what Chrome
// does.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  configurable: true,
  value: (query: string) => ({
    matches: query === "",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

afterEach(cleanup);

const drawn = (value: number) => {
  render(
    <MantineProvider>
      <Progress value={value} />
    </MantineProvider>,
  );
  return Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"));
};

describe("Progress", () => {
  it("draws the 10% floor for a job that has not started", () => {
    expect(drawn(0)).toBe(10);
  });

  it("draws the 10% floor for a fraction below it", () => {
    expect(drawn(4)).toBe(10);
  });

  it("draws the 10% floor for a negative fraction", () => {
    expect(drawn(-20)).toBe(10);
  });

  it("draws a fraction between the floor and the cap unchanged", () => {
    expect(drawn(42)).toBe(42);
  });

  it("draws a finished job in full", () => {
    expect(drawn(100)).toBe(100);
  });

  it("caps a fraction above 100% at the full track", () => {
    expect(drawn(150)).toBe(100);
  });

  it("draws the 10% floor when the fraction is not finite", () => {
    expect(drawn(Number.NaN)).toBe(10);
  });
});
