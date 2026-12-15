import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { cli: "src/cli/index.ts" },
    format: ["esm"],
    target: "node20",
    dts: false,
    clean: false,
    splitting: false,
    sourcemap: false,
  },
  {
    entry: { index: "src/index.ts" },
    format: ["esm"],
    target: "node20",
    dts: true,
    clean: false,
    splitting: false,
    sourcemap: false,
  },
]);
