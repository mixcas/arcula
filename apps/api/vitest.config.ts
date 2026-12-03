import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    // One row before the workers fork: the OAuth provider's resource seed,
    // which it otherwise races to insert from every worker's first request.
    // See tests/globalSetup.ts.
    globalSetup: "./tests/globalSetup.ts",

    // Same stance as the other suites: an unhandled rejection inside a test
    // should fail the run, not scroll past in a separate block.
    dangerouslyIgnoreUnhandledErrors: false,

    // Every test here may put a JPEG through Sharp, a presigned PUT and the
    // S3 stand-in before asserting — real work that a loaded runner can push
    // past Vitest's 5-second default without anything being hung. The bound
    // stays finite, so a genuine deadlock still fails the run, just later.
    testTimeout: 20_000,
  },
});
