import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB_SRC = fileURLToPath(new URL('../apps/web/src', import.meta.url));
const WEB_INDEX = fileURLToPath(new URL('../apps/web/index.html', import.meta.url));

const TAILWIND_PALETTE =
  /(?:^|[\s"'])(?:bg|text|border|ring|fill|stroke|from|to|via|divide|outline|decoration|shadow|accent)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
/**
 * shadcn's registry ships against its own palette variables. They are replaced with this
 * project's tokens when a component is added, so any of them reappearing is a regression.
 */
const SHADCN_PALETTE =
  /(?:^|[\s"':])(?:bg|text|border|ring|fill|stroke|divide|outline|shadow|caret|placeholder)-(?:background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent-foreground|destructive|destructive-foreground|input)\b/;
const ARBITRARY_VALUE = /[\w-]+-\[[^\]]+\]/;
const HARD_CODED_HEX = /#[0-9a-fA-F]{3,8}\b/;

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const sourceFiles = walk(WEB_SRC).filter((file) => ['.ts', '.tsx', '.css'].includes(extname(file)));

test('the web app contains source files to check', () => {
  assert.ok(sourceFiles.length > 5);
});

test('no Tailwind palette utilities', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const content = readFileSync(file, 'utf8');
    const match = content.match(TAILWIND_PALETTE);
    if (match) {
      offenders.push(`${file}: ${match[0].trim()}`);
    }
  }
  assert.deepEqual(offenders, [], 'use a semantic token instead of a Tailwind palette colour');
});

test('no arbitrary utility values', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const content = readFileSync(file, 'utf8');
    const match = content.match(ARBITRARY_VALUE);
    if (match) {
      offenders.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, [], 'add the value as a token and use the semantic utility instead');
});

test('no hard-coded colours in the web app', () => {
  const files = [...sourceFiles, WEB_INDEX];
  const offenders = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const match = content.match(HARD_CODED_HEX);
    if (match) {
      offenders.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(offenders, [], 'colours live in design/tokens.json');
});

test('no shadcn palette variables survive in a component', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const content = readFileSync(file, 'utf8');
    const match = content.match(SHADCN_PALETTE);
    if (match) {
      offenders.push(`${file}: ${match[0].trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'restyle a registry component to this project tokens instead of keeping its palette',
  );
});

test('every registry component merges classes through the shared helper', () => {
  const uiDirectory = join(WEB_SRC, 'components', 'ui');
  const components = walk(uiDirectory).filter(
    (file) => extname(file) === '.tsx' && !file.endsWith('.test.tsx'),
  );
  const missing = components.filter(
    (file) => !readFileSync(file, 'utf8').includes("from '@/lib/utils'"),
  );

  assert.ok(components.length >= 15, 'expected the shadcn primitives to be present');
  assert.deepEqual(missing, [], 'a registry component must import cn from @/lib/utils');
});
