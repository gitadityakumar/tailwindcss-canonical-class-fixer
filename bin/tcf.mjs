#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = process.cwd();
const projectRequire = createRequire(path.join(root, "package.json"));
const options = parseArgs(process.argv.slice(2));
const write = options.write;
const check = options.check || !write;
const rootFontSize = options.rootFontSize;
const cssPath = resolveCssPath(options.css);
const positional = options.positional;
const tailwind = await loadTailwind();

const sourceExtensions = new Set([".js", ".jsx", ".ts", ".tsx", ".html"]);
const ignoredDirectories = new Set([
  ".git",
  ".next",
  ".turbo",
  "coverage",
  "dist",
  "build",
  "node_modules",
  "out",
]);
const classHelpers = new Set(["cn", "clsx", "classNames", "cva", "twMerge"]);

const designSystem = await loadDesignSystem();
const files = await collectSourceFiles(positional.length ? positional : [root]);
const changedFiles = [];
const manualReview = [];
let replacementCount = 0;

for (const file of files) {
  const original = await readFile(file, "utf8");
  const result =
    path.extname(file) === ".html"
      ? collectHtmlReplacements(file, original)
      : collectScriptReplacements(file, original);

  manualReview.push(...result.manualReview);

  if (result.replacements.length === 0) {
    continue;
  }

  replacementCount += result.replacements.length;
  changedFiles.push({ file, replacements: result.replacements });

  if (write) {
    await writeFile(file, applyReplacements(original, result.replacements));
  }
}

printSummary({ changedFiles, manualReview, replacementCount, write });

if (check && replacementCount > 0) {
  process.exitCode = 1;
}

function parseArgs(rawArgs) {
  const parsed = {
    check: false,
    css: null,
    positional: [],
    rootFontSize: 16,
    write: false,
  };

  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index];

    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }

    if (arg === "--write") {
      parsed.write = true;
      continue;
    }

    if (arg === "--check") {
      parsed.check = true;
      continue;
    }

    if (arg === "--css") {
      parsed.css = requireOptionValue(rawArgs, ++index, "--css");
      continue;
    }

    if (arg.startsWith("--css=")) {
      parsed.css = arg.slice("--css=".length);
      continue;
    }

    if (arg === "--root-font-size") {
      parsed.rootFontSize = readNumberValue(
        requireOptionValue(rawArgs, ++index, "--root-font-size"),
        "--root-font-size",
      );
      continue;
    }

    if (arg.startsWith("--root-font-size=")) {
      parsed.rootFontSize = readNumberValue(
        arg.slice("--root-font-size=".length),
        "--root-font-size",
      );
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    parsed.positional.push(arg);
  }

  return parsed;
}

function requireOptionValue(args, index, option) {
  const value = args[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`${option} requires a value.`);
  }
  return value;
}

function readNumberValue(rawValue, option) {
  const value = Number(rawValue);
  if (!Number.isFinite(value)) {
    throw new Error(`${option} must be a number.`);
  }
  return value;
}

function resolveCssPath(explicitCssPath) {
  if (explicitCssPath) {
    const explicit = path.resolve(root, explicitCssPath);
    if (!existsSync(explicit)) {
      throw new Error(`Tailwind CSS entry not found: ${explicitCssPath}`);
    }
    return explicit;
  }

  for (const candidate of [
    "app/globals.css",
    "src/app/globals.css",
    "src/styles/globals.css",
    "styles/globals.css",
    "src/globals.css",
    "src/index.css",
    "src/app.css",
    "src/tailwind.css",
    "globals.css",
    "tailwind.css",
    "app.css",
  ]) {
    const absolute = path.join(root, candidate);
    if (existsSync(absolute)) return absolute;
  }

  return null;
}

async function loadDesignSystem() {
  const css = cssPath ? await readFile(cssPath, "utf8") : '@import "tailwindcss";';

  return await tailwind.__unstable__loadDesignSystem(css, {
    base: root,
    from: cssPath ?? path.join(root, "tailwind.css"),
    loadStylesheet,
  });
}

async function loadStylesheet(id, base) {
  const file =
    id === "tailwindcss"
      ? resolveTailwindStylesheet()
      : path.resolve(base, id);

  return {
    path: file,
    base: path.dirname(file),
    content: await readFile(file, "utf8"),
  };
}

async function loadTailwind() {
  const candidates = [
    () => projectRequire("tailwindcss"),
    () => require("tailwindcss"),
  ];

  for (const loadCandidate of candidates) {
    try {
      const module = loadCandidate();
      if (typeof module.__unstable__loadDesignSystem === "function") {
        return module;
      }
    } catch {
      // Try the next resolver.
    }
  }

  throw new Error(
    "Unable to load Tailwind CSS v4. Install tailwindcss@^4 in the target project.",
  );
}

function resolveTailwindStylesheet() {
  for (const resolveCandidate of [
    () => projectRequire.resolve("tailwindcss/index.css"),
    () => require.resolve("tailwindcss/index.css"),
  ]) {
    try {
      return resolveCandidate();
    } catch {
      // Try the next resolver.
    }
  }

  throw new Error("Unable to resolve tailwindcss/index.css.");
}

async function collectSourceFiles(entries) {
  const files = [];

  for (const entry of entries) {
    const absolute = path.resolve(root, entry);
    if (!existsSync(absolute)) continue;

    const info = await stat(absolute);
    if (info.isDirectory()) {
      await walk(absolute, files);
    } else if (sourceExtensions.has(path.extname(absolute))) {
      files.push(absolute);
    }
  }

  return files.sort();
}

async function walk(directory, files) {
  for (const dirent of await readdir(directory, { withFileTypes: true })) {
    if (dirent.isDirectory()) {
      if (!ignoredDirectories.has(dirent.name)) {
        await walk(path.join(directory, dirent.name), files);
      }
      continue;
    }

    const file = path.join(directory, dirent.name);
    if (sourceExtensions.has(path.extname(file))) {
      files.push(file);
    }
  }
}

function collectScriptReplacements(file, text) {
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file),
  );
  const replacements = new Map();
  const manualReview = [];

  visit(sourceFile);

  return {
    replacements: dedupeAndSortReplacements(Array.from(replacements.values())),
    manualReview,
  };

  function visit(node) {
    if (ts.isJsxAttribute(node) && isClassAttribute(node)) {
      inspectJsxAttribute(node);
      return;
    }

    if (ts.isCallExpression(node) && isClassHelperCall(node)) {
      for (const argument of node.arguments) {
        inspectClassExpression(argument);
      }
      return;
    }

    ts.forEachChild(node, visit);
  }

  function inspectJsxAttribute(node) {
    const initializer = node.initializer;
    if (!initializer) return;

    if (ts.isStringLiteral(initializer)) {
      addStringReplacement(initializer);
      return;
    }

    if (!ts.isJsxExpression(initializer) || !initializer.expression) {
      return;
    }

    inspectClassExpression(initializer.expression);
  }

  function inspectClassExpression(node) {
    if (ts.isStringLiteralLike(node)) {
      addStringReplacement(node);
      return;
    }

    if (ts.isCallExpression(node) && isClassHelperCall(node)) {
      for (const argument of node.arguments) {
        inspectClassExpression(argument);
      }
      return;
    }

    if (ts.isTemplateExpression(node)) {
      inspectTemplateExpression(node);
      return;
    }

    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) inspectClassExpression(element);
      return;
    }

    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) {
          inspectClassExpression(property.initializer);
        }
      }
      return;
    }

    if (ts.isConditionalExpression(node)) {
      inspectClassExpression(node.whenTrue);
      inspectClassExpression(node.whenFalse);
      return;
    }

    if (ts.isParenthesizedExpression(node)) {
      inspectClassExpression(node.expression);
    }
  }

  function addStringReplacement(node) {
    const start = node.getStart(sourceFile) + 1;
    const end = node.getEnd() - 1;
    const raw = text.slice(start, end);
    const fixed = canonicalizeClassList(raw);

    if (fixed === raw) return;

    replacements.set(`${start}:${end}`, {
      start,
      end,
      newText: fixed,
      before: raw,
      after: fixed,
    });
  }

  function inspectTemplateExpression(node) {
    const chunks = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    for (const chunk of chunks) {
      if (!chunk.trim()) continue;
      const fixed = canonicalizeClassList(chunk);
      if (fixed === chunk) continue;

      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      manualReview.push({
        file,
        line: position.line + 1,
        before: chunk,
        after: fixed,
      });
    }
  }
}

function collectHtmlReplacements(file, text) {
  const replacements = [];
  const manualReview = [];
  const pattern = /\bclass\s*=\s*(["'])(.*?)\1/gs;

  for (const match of text.matchAll(pattern)) {
    const before = match[2];
    const after = canonicalizeClassList(before);
    if (before === after) continue;

    const start = match.index + match[0].indexOf(before);
    replacements.push({ start, end: start + before.length, newText: after, before, after });
  }

  return { replacements: dedupeAndSortReplacements(replacements), manualReview };
}

function scriptKind(file) {
  switch (path.extname(file)) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".ts":
      return ts.ScriptKind.TS;
    default:
      return ts.ScriptKind.JS;
  }
}

function isClassAttribute(node) {
  const name = node.name.getText();
  return name === "class" || name === "className";
}

function isClassHelperCall(node) {
  const name = callName(node.expression);
  return name !== null && classHelpers.has(name);
}

function callName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function canonicalizeClassList(classList) {
  return classList
    .split(/(\s+)/)
    .map((part) => {
      if (!part || /^\s+$/.test(part)) return part;
      return designSystem.canonicalizeCandidates([part], { rem: rootFontSize })[0] ?? part;
    })
    .join("");
}

function dedupeAndSortReplacements(replacements) {
  return replacements
    .sort((a, b) => a.start - b.start)
    .filter((replacement, index, sorted) => {
      const previous = sorted[index - 1];
      return !previous || replacement.start >= previous.end;
    });
}

function applyReplacements(text, replacements) {
  let result = text;
  for (const replacement of [...replacements].sort((a, b) => b.start - a.start)) {
    result =
      result.slice(0, replacement.start) +
      replacement.newText +
      result.slice(replacement.end);
  }
  return result;
}

function printSummary({ changedFiles, manualReview, replacementCount, write }) {
  if (replacementCount === 0) {
    console.log("No non-canonical Tailwind classes found.");
  } else {
    console.log(
      `${write ? "Fixed" : "Found"} ${replacementCount} class replacement${
        replacementCount === 1 ? "" : "s"
      } in ${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"}.`,
    );

    for (const { file, replacements } of changedFiles) {
      console.log(path.relative(root, file));
      for (const replacement of replacements) {
        console.log(`  ${replacement.before} -> ${replacement.after}`);
      }
    }
  }

  if (manualReview.length > 0) {
    console.log("");
    console.log("Manual review needed for dynamic template literals:");
    for (const item of manualReview) {
      console.log(
        `${path.relative(root, item.file)}:${item.line} ${item.before} -> ${item.after}`,
      );
    }
  }
}

function printHelp() {
  console.log(`Usage: tcf [options] [files-or-dirs...]

Options:
  --check                    Report non-canonical classes and exit non-zero when found.
  --write                    Rewrite files in place.
  --css <path>               Tailwind CSS entry file. Auto-detected when omitted.
  --root-font-size <number>  Root font size for px/rem canonicalization. Default: 16.
`);
}
