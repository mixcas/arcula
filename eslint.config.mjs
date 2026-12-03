// ESLint flat config (ESLint 9+ / Vite-style).
// Type-aware TypeScript + React 19 rules, with Prettier owning formatting.
//
// Note on the TypeScript pin: typescript-eslint@8.70.x only supports
// `>=4.8.4 <6.1.0`. The project therefore uses typescript@6.0.3.

import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettierRecommended from "eslint-config-prettier";
import { globalIgnores } from "eslint/config";

export default tseslint.config(
  // Files ESLint should never lint
  globalIgnores([
    // Unanchored: build output and node_modules now live under apps/* too.
    "**/dist/**",
    "**/node_modules/**",
    // CDK synth output (generated template + the 13 MB asset copy).
    "**/cdk.out/**",
    "apps/web/public/**",
    "eslint.config.mjs",
    // Root tooling config with no root tsconfig for type-aware linting; knip
    // reads it, Prettier formats it.
    "knip.config.ts",
  ]),

  // Stand-alone JS / build & config scripts (Node context, no TS types)
  {
    name: "js/scripts",
    files: ["**/*.{js,mjs,cjs}"],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node },
    },
  },

  // TypeScript + React — type-aware
  {
    name: "ts/react",
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
    ],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.browser },
      parser: tseslint.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        project: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // React Hooks rules
      ...reactHooks.configs.recommended.rules,

      // React Refresh rules
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],

      // Match tsconfig's noUnusedLocals/noUnusedParameters but allow `_`-prefixed.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },

  // Node-context TypeScript — the tests, the API and the CDK app. Keeps the
  // same type-aware settings as the block above (each file resolves its
  // nearest tsconfig) but swaps the browser globals for Node's.
  {
    name: "ts/node",
    files: [
      "apps/web/tests/**/*.ts",
      "apps/web/vitest.config.ts",
      "packages/shared/tests/**/*.ts",
      "packages/shared/vitest.config.ts",
      "packages/db/tests/**/*.ts",
      "packages/db/vitest.config.ts",
      "packages/db/drizzle.config.ts",
      "apps/api/src/**/*.ts",
      "apps/api/scripts/**/*.ts",
      "apps/api/tests/**/*.ts",
      "apps/api/vitest.config.ts",
      // Repository tooling: the pointer resolver and its suite, run by bun.
      "scripts/**/*.ts",
      "scripts/tests/**/*.ts",
      // The standalone CDK app (own tsconfig, own tsc at synth; Node
      // context — process, __dirname, fs).
      "infra/cdk/src/**/*.ts",
      "infra/cdk/tests/**/*.ts",
      "infra/cdk/vitest.config.mts",
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // Every bar in the web app goes through the shared Progress wrapper, which
  // holds the drawn width at a 10% floor, a 100% cap and a finite-value guard.
  // Mantine's own Progress draws nothing at 0, which reads like a stalled bar,
  // so a direct import is banned everywhere in the web source but the wrapper.
  {
    name: "web/no-direct-mantine-progress",
    files: ["apps/web/src/**/*.{ts,tsx}"],
    ignores: ["apps/web/src/components/Progress.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@mantine/core",
              importNames: ["Progress"],
              message:
                'Import Progress from "@/components/Progress" instead of "@mantine/core": the wrapper keeps every bar at the 10% floor so a started job never draws an empty track.',
            },
          ],
        },
      ],
    },
  },

  // Prettier LAST so it wins any rule conflict with @typescript-eslint stylistic.
  prettierRecommended,
);
