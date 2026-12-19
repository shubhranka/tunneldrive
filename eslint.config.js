import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "design", "vscode/out"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Terminal output parsing needs control characters in regexes.
      "no-control-regex": "off",
    },
  },
  {
    // The VS Code extension runs in Node, not the browser.
    files: ["vscode/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
);
