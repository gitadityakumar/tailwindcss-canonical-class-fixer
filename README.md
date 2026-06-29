# tcf

`tcf` is a small CLI for Tailwind CSS v4 projects. It checks and rewrites utility classes to the canonical form reported by Tailwind's design system, such as:

- `leading-[48px]` -> `leading-12`
- `max-w-[960px]` -> `max-w-240`
- `border-[var(--gray-alpha-400)]` -> `border-(--gray-alpha-400)`

## Install

```bash
pnpm add -D @100xadi/tcf
```

## Usage

```bash
tcf --check
tcf --write
tcf --write --css src/app/globals.css
tcf --check app/components app/page.tsx
```

`--check` exits with code `1` when non-canonical classes are found. `--write` rewrites files in place.

## Options

```text
--check                    Report non-canonical classes and exit non-zero when found.
--write                    Rewrite files in place.
--css <path>               Tailwind CSS entry file. Auto-detected when omitted.
--root-font-size <number>  Root font size for px/rem canonicalization. Default: 16.
```

## Package Scripts

In a consuming project:

```json
{
  "scripts": {
    "tailwind:canonical:check": "tcf --check",
    "tailwind:canonical:fix": "tcf --write"
  }
}
```

## Requirements

- Node.js 20+
- Tailwind CSS v4 project

## Notes

The CLI rewrites static class strings in JSX/TSX/JS/HTML and common helper calls such as `cn(...)`, `clsx(...)`, `classNames(...)`, `cva(...)`, and `twMerge(...)`. Dynamic template literals are reported for manual review instead of being rewritten automatically.
