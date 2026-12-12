// ESLint flat config for app/ (app/eslint.config.mjs re-exports this file).
// It lives here so its plugins resolve from tools/quality/node_modules, where
// typescript-eslint gets the TypeScript 6 compiler API it needs.
//
// Existing violations are recorded in app/eslint-suppressions.json; only new
// ones fail. See AGENTS.md for how to prune it after fixing old ones.
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  {
    ignores: ["out/**", "dist/**", "build/**", "node_modules/**", "scripts/**"],
  },
  {
    files: ["src/**/*.{ts,tsx}", "demo/**/*.ts", "electron/**/*.ts", "*.config.ts"],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
      "react-hooks": reactHooks,
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "no-alert": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
];
