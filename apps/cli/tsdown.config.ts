import { defineConfig } from "tsdown"

export default defineConfig({
  format: ["cjs", "esm"],
  entry: ["src/index.ts"],
  // Binary-only package with an empty entry export; skip .d.ts emit so tsdown does not require the TS 5/6 compiler API.
  dts: false,
  shims: true,
  deps: {
    skipNodeModulesBundle: false,
    // https://github.com/egoist/tsdown/issues/619
    alwaysBundle: [/(.*)/],
  },
  clean: true,
  // target: 'node20',
  platform: "node",
  minify: true,
  unbundle: false,
  // splitting: false,
  // external: ["react"],
  // esbuildOptions(options) {
  //   options.jsx = "automatic"
  // },
  sourcemap: false,
  treeshake: true,
})
