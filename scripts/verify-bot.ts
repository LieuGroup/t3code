#!/usr/bin/env node
// Fast 16 GB RAM-safe verification strictly for LilBot surfaces.
// Usage: node scripts/verify-bot.ts [--format] [--all] [--build-server] [--base <ref>]

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const VP_BIN = NodePath.join(ROOT, "node_modules", ".bin", "vp");

const LILBOT_LINT_DEFAULTS = [
  "packages/bot-core",
  "packages/contracts/src/botPlatform.ts",
  "apps/server/src/botPlatform",
  "apps/web/src/components/bots",
  "apps/mobile/src/features/bots",
];

interface Options {
  readonly format: boolean;
  readonly all: boolean;
  readonly buildServer: boolean;
  readonly baseRef: string | null;
}

function parseArgs(argv: ReadonlyArray<string>): Options {
  let format = false;
  let all = false;
  let buildServer = false;
  let baseRef: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--format") {
      format = true;
    } else if (arg === "--all") {
      all = true;
    } else if (arg === "--build-server") {
      buildServer = true;
    } else if (arg === "--base") {
      baseRef = argv[i + 1] ?? null;
      i += 1;
    }
  }
  return { format, all, buildServer, baseRef };
}

function gitLines(args: ReadonlyArray<string>): Array<string> {
  const res = NodeChildProcess.spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (res.status !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function collectChangedFiles(baseRef: string | null): Array<string> {
  const files = new Set<string>();
  if (baseRef !== null) {
    for (const file of gitLines([
      "diff",
      "--name-only",
      "--diff-filter=ACMR",
      `${baseRef}...HEAD`,
    ])) {
      files.add(file);
    }
  }
  for (const file of gitLines(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"])) {
    files.add(file);
  }
  for (const file of gitLines(["ls-files", "--others", "--exclude-standard"])) {
    files.add(file);
  }
  return [...files].filter((file) => NodeFS.existsSync(NodePath.join(ROOT, file))).sort();
}

function runStep(label: string, command: string, args: ReadonlyArray<string>, cwd = ROOT): void {
  const started = Date.now();
  console.log(`\n==> ${label}`);
  const result = NodeChildProcess.spawnSync(command, args, { cwd, stdio: "inherit" });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) {
    console.error(`\n[FAIL] ${label} (${elapsed}s)`);
    process.exit(result.status ?? 1);
  }
  console.log(`[PASS] ${label} (${elapsed}s)`);
}

function isCodeFile(file: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file);
}

function isFormattableFile(file: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|css)$/.test(file);
}

function main(): void {
  const startedAll = Date.now();
  const options = parseArgs(process.argv.slice(2));

  if (!NodeFS.existsSync(VP_BIN)) {
    console.error(`Missing ${VP_BIN}. Run dependency install first.`);
    process.exit(1);
  }

  const changed = collectChangedFiles(options.baseRef);
  const fullBotScope = options.all || changed.length === 0;
  const codeChanged = changed.filter(isCodeFile);
  const formatTargets = changed.filter(isFormattableFile);

  if (formatTargets.length > 0) {
    runStep(
      options.format
        ? `Format ${formatTargets.length} changed file(s)`
        : `Check format (${formatTargets.length} file(s))`,
      VP_BIN,
      options.format ? ["fmt", ...formatTargets] : ["fmt", "--check", ...formatTargets],
    );
  }

  const lintTargets = fullBotScope
    ? [...new Set([...LILBOT_LINT_DEFAULTS, ...codeChanged])]
    : codeChanged.length > 0
      ? codeChanged
      : [];

  if (lintTargets.length > 0) {
    runStep(`Type-aware lint & type-check (${lintTargets.length} target(s))`, VP_BIN, [
      "lint",
      "--type-aware",
      "--type-check",
      "--threads=2",
      ...lintTargets,
    ]);
  }

  const contractsTouched =
    fullBotScope || changed.some((file) => file.startsWith("packages/contracts/"));
  const botCoreTouched =
    contractsTouched || changed.some((file) => file.startsWith("packages/bot-core/"));

  if (contractsTouched) {
    runStep(
      "Typecheck packages/contracts",
      VP_BIN,
      ["run", "typecheck"],
      NodePath.join(ROOT, "packages/contracts"),
    );
  }
  if (botCoreTouched) {
    runStep(
      "Typecheck packages/bot-core",
      VP_BIN,
      ["run", "typecheck"],
      NodePath.join(ROOT, "packages/bot-core"),
    );
  }

  const testTargets = new Set<string>();
  if (fullBotScope || botCoreTouched) {
    testTargets.add("packages/bot-core");
    testTargets.add("apps/server/src/botPlatform");
  } else if (changed.some((file) => file.startsWith("apps/server/src/botPlatform/"))) {
    testTargets.add("apps/server/src/botPlatform");
  }

  for (const file of changed) {
    if (!file.startsWith("apps/server/src/orchestration-v2/") || !file.endsWith(".ts")) continue;
    if (file.endsWith(".test.ts")) {
      testTargets.add(file);
    } else {
      const candidate = file.replace(/\.ts$/, ".test.ts");
      if (NodeFS.existsSync(NodePath.join(ROOT, candidate))) {
        testTargets.add(candidate);
      }
    }
  }

  if (testTargets.size > 0) {
    runStep(`Run LilBot tests (${[...testTargets].join(", ")})`, VP_BIN, [
      "test",
      "run",
      ...testTargets,
    ]);
  }

  if (options.buildServer) {
    runStep(
      "Build apps/server bundle",
      VP_BIN,
      ["run", "build:bundle"],
      NodePath.join(ROOT, "apps/server"),
    );
  }

  const total = ((Date.now() - startedAll) / 1000).toFixed(1);
  console.log(`\nAll LilBot checks passed in ${total}s.`);
}

main();
