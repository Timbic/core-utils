import fs from "node:fs";
import path from "node:path";
import mri from "mri";
import * as prompts from "@clack/prompts";
import { HELP_MESSAGE, PRETTIER_PLUGINS } from "./utils.ts";

export interface InitOptions {
	argv?: string[];
	cwd?: string;
}

// Main function
export async function init({ argv = process.argv.slice(2), cwd = process.cwd() }: InitOptions = {}) {
	// Arguments from cli
	const args = mri<{
		prettier?: string;
		eslint?: string;
		stylelint?: string;
		husky?: boolean;
		help?: boolean;
		interactive?: boolean;
	}>(argv, {
		string: ["prettier", "eslint", "stylelint"],
		boolean: ["husky", "interactive", "help"],
		alias: { h: "help", i: "interactive" },
	});

	if (args.help) return console.log(HELP_MESSAGE);

	const isInteractive = args.interactive ?? process.stdin.isTTY;

	function cancel() {
		return prompts.cancel("Operation cancelled");
	}

	async function ask(message: string) {
		const result = await prompts.confirm({ message });
		return prompts.isCancel(result) ? cancel() : result;
	}

	// 1. Get target dir
	function formatTargetDir(targetDir: string) {
		return targetDir
			.trim()
			.replace(/[<>:"\\|?*]/g, "")
			.replace(/\/+$/g, "");
	}

	let targetDir = formatTargetDir(String(args._[0] ?? ""));
	if (!fs.existsSync(targetDir)) {
		if (!isInteractive) return prompts.log.error(`Target directory "${targetDir}" does not exist.`);

		const result = await prompts.text({
			message: "Target directory",
			initialValue: ".",
			placeholder: "my-project",
			validate: (value) => (value && fs.existsSync(formatTargetDir(value)) ? undefined : "Directory does not exist"),
		});
		if (prompts.isCancel(result)) return cancel();
		targetDir = formatTargetDir(result);
	}

	// 2. Check if it has package.json
	const root = path.resolve(cwd, targetDir);
	const packageJsonPath = path.join(root, "package.json");
	if (!fs.existsSync(packageJsonPath)) return prompts.log.error(`"${root}" is not a Node.js project (no package.json found).`);

	// 3. Parse and select options for prettier, eslint and stylelint

	// mri gives string flags "" when they have no value.
	function parseToolingOption(value?: string) {
		if (value === undefined) return value;
		if (value === "" || value === "true") return true;
		if (value === "false") return false;
		return value.includes(",") ? value.split(",") : [value];
	}

	let prettierOption = parseToolingOption(args.prettier);

	const invalidPlugins = [prettierOption]
		.flat()
		.filter((value): value is string => typeof value === "string")
		.filter((name) => !PRETTIER_PLUGINS.map((plugin) => plugin.name as string).includes(name));

	if (invalidPlugins.length) {
		prompts.log.warn(`"${invalidPlugins.join(", ")}" isn't a valid Prettier plugin.`);
		prettierOption = true;
	}

	if (prettierOption === undefined && isInteractive) {
		const result = await ask("Add Prettier?");
		if (result === undefined) return;
		prettierOption = result;
	}

	if (prettierOption === true && isInteractive) {
		const result = await prompts.multiselect({
			message: "Select plugins to include:",
			options: PRETTIER_PLUGINS.map((plugin) => ({ value: plugin.name, label: plugin.color(plugin.name) })),
			required: false,
		});
		if (prompts.isCancel(result)) return cancel();
		prettierOption = result;
	}

	let eslintOption = parseToolingOption(args.eslint);
	// No ESLint plugins/values yet — any supplied value just means "enable" (remove once added).
	if (Array.isArray(eslintOption)) eslintOption = true;

	if (eslintOption === undefined && isInteractive) {
		const result = await ask("Add ESLint?");
		if (result === undefined) return;
		eslintOption = result;
	}

	let stylelintOption = parseToolingOption(args.stylelint);
	// No Stylelint plugins/values yet — any supplied value just means "enable" (remove once added).
	if (Array.isArray(stylelintOption)) stylelintOption = true;

	if (stylelintOption === undefined && isInteractive) {
		const result = await ask("Add Stylelint?");
		if (result === undefined) return;
		stylelintOption = result;
	}

	// 4. Select option for Husky + lint-staged

	let huskyOption = args.husky;
	if (huskyOption === undefined && isInteractive) {
		const result = await ask("Add Husky + lint-staged?");
		if (result === undefined) return;
		huskyOption = result;
	}

	// 5. Create the files
	prompts.log.step(`Scaffolding instruments in ${root}...`);

	function createConfigFile(name: string, value: string) {
		const file = path.join(root, name);
		fs.writeFileSync(file, value);
	}

	function writeConfig(name: string, options = "") {
		const config = `import withTimbic from "@timbic/core-utils/${name}";\n\nexport default withTimbic(${options});\n`;
		createConfigFile(`${name}.config.ts`, config);
	}

	if (prettierOption) {
		const plugins = Array.isArray(prettierOption) ? prettierOption : [];
		const options = plugins.length ? `{}, { ${plugins.map((name) => `${name}: true`).join(", ")} }` : "";
		writeConfig("prettier", options);
	}

	if (eslintOption) writeConfig("eslint");

	if (stylelintOption) writeConfig("stylelint");

	if (huskyOption) {
		const huskyDir = path.join(root, ".husky");
		fs.mkdirSync(huskyDir, { recursive: true });
		fs.writeFileSync(path.join(huskyDir, "pre-commit"), "lint-staged\n", { mode: 0o755 });
	}

	const pluginExtensions: Record<string, string[]> = { yaml: ["yaml", "yml"], astro: ["astro"] };
	const extensions = new Set(["js", "ts", "md", "json", "vue"]);
	if (Array.isArray(prettierOption)) {
		for (const plugin of prettierOption) pluginExtensions[plugin]?.forEach((ext) => extensions.add(ext));
	}

	const lintStaged: Record<string, string[]> = {
		...(prettierOption ? { [`*.{${[...extensions].join(",")}}`]: ["prettier --write"] } : {}),
		...(eslintOption ? { "*.{js,ts}": ["eslint --fix"] } : {}),
		...(stylelintOption ? { "*.{css,vue}": ["stylelint --fix"] } : {}),
	};

	type PackageJson = Record<string, unknown> & {
		scripts?: Record<string, string>;
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};

	function updatePackageJson(update: (file: PackageJson) => void) {
		const text = fs.readFileSync(packageJsonPath, "utf8");
		const packageJson = JSON.parse(text) as PackageJson;
		const indent = /\t/.test(text) ? "\t" : 2;
		update(packageJson);
		fs.writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, indent)}\n`);
	}

	function addPackageJsonScript(file: PackageJson, name: string, command: string) {
		file.scripts ??= {};
		const existing = file.scripts[name];
		if (!existing) {
			file.scripts[name] = command;
			return;
		}

		const commands = existing.split("&&").map((part) => part.trim());
		if (!commands.includes(command)) file.scripts[name] = [...commands, command].join(" && ");
	}

	function addDevDependency(file: PackageJson, name: string, version: string) {
		if (file.dependencies?.[name] || file.devDependencies?.[name]) return;
		file.devDependencies ??= {};
		file.devDependencies[name] = version;
	}

	updatePackageJson((file) => {
		if (prettierOption || eslintOption || stylelintOption || huskyOption) {
			// The generated config files import this package, so it must be installed in the target project.
			const version = (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string })
				.version;

			addDevDependency(file, "@timbic/core-utils", `^${version}`);
		}

		if (prettierOption) {
			addPackageJsonScript(file, "fmt", "prettier --cache --write .");
			addPackageJsonScript(file, "fmt:chk", "prettier --check .");
		}
		if (eslintOption) {
			addPackageJsonScript(file, "lint", "eslint --cache");
			addPackageJsonScript(file, "lint:fix", "eslint --cache --fix");
		}
		if (stylelintOption) {
			addPackageJsonScript(file, "csslint", `stylelint --cache "**/*.{css,vue}" `);
			addPackageJsonScript(file, "csslint:fix", `stylelint --cache --fix "**/*.{css,vue}"`);
		}
		if (huskyOption) {
			addPackageJsonScript(file, "prepare", "husky");
			if (Object.keys(lintStaged).length) file["lint-staged"] = lintStaged;
		}
	});
}
