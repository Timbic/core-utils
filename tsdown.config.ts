import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/prettier.ts", "src/eslint.ts", "src/stylelint.ts"],
	target: "node22",
	minify: true,
	fixedExtension: false,
	dts: { entry: ["src/*.ts", "!src/index.ts"] },
	deps: { onlyBundle: false },
	inputOptions: { resolve: { mainFields: ["module", "main"] } },
});
