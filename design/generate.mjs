#!/usr/bin/env node
/**
 * Generates design/tokens.css and design/theme.css from design/tokens.json.
 *
 * tokens.json is the only place a colour, length, font, radius, shadow or
 * motion value is written. The two CSS files are generated artifacts and are
 * committed so the app can build without a generation step; `npm test` fails
 * when they drift.
 *
 *   node design/generate.mjs          write both files
 *   node design/generate.mjs --check  exit 1 if the committed files are stale
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const TOKENS_PATH = fileURLToPath(new URL('./tokens.json', import.meta.url));
const TOKENS_CSS_PATH = fileURLToPath(new URL('./tokens.css', import.meta.url));
const THEME_CSS_PATH = fileURLToPath(new URL('./theme.css', import.meta.url));

const HEADER =
  '/* Generated from design/tokens.json by design/generate.mjs. Do not edit by hand. */';

/**
 * @typedef {{ size: string, lineHeight: string, weight: string, letterSpacing?: string }} TypeStep
 * @typedef {{ label: string, fg: string, bg: string, min: number }} ContrastPair
 * @typedef {{
 *   meta: { name: string, version: string },
 *   color: { light: Record<string, string>, dark: Record<string, string> },
 *   contrastPairs: ContrastPair[],
 *   typography: { fontFamily: { sans: string, mono: string }, scale: Record<string, TypeStep> },
 *   spacing: { unit: string },
 *   radius: Record<string, string>,
 *   border: Record<string, string>,
 *   shadow: { light: Record<string, string>, dark: Record<string, string> },
 *   motion: { duration: Record<string, string>, ease: Record<string, string> },
 * }} Tokens
 */

/** @param {Tokens} tokens */
function renderColorVariables(colors) {
  return Object.entries(colors)
    .map(([name, value]) => `  --${name}: ${value};`)
    .join('\n');
}

/** @param {Tokens} tokens */
export function renderTokensCss(tokens) {
  const { light, dark } = tokens.color;
  const lightKeys = Object.keys(light);
  const darkKeys = Object.keys(dark);
  if (
    lightKeys.length !== darkKeys.length ||
    lightKeys.some((key, index) => darkKeys[index] !== key)
  ) {
    throw new Error(
      'tokens.json: light and dark themes must declare the same colour roles in the same order',
    );
  }

  const staticVariables = [
    ...Object.entries(tokens.typography.fontFamily).map(
      ([name, value]) => `  --font-family-${name}: ${value};`,
    ),
    ...Object.entries(tokens.motion.duration).map(
      ([name, value]) => `  --duration-${name}: ${value};`,
    ),
    ...Object.entries(tokens.motion.ease).map(([name, value]) => `  --ease-${name}: ${value};`),
    ...Object.entries(tokens.shadow.light).map(([name, value]) => `  --shadow-${name}: ${value};`),
  ].join('\n');

  /**
   * Dark mode carries its own elevation: a light-theme shadow reads as a grey halo on a
   * near-black page. Colours and shadows both flip, so both live in the dark blocks.
   */
  const darkVariables = [
    ...renderColorVariables(dark).split('\n'),
    ...Object.entries(tokens.shadow.dark).map(([name, value]) => `  --shadow-${name}: ${value};`),
  ]
    .map((line) => `  ${line}`)
    .join('\n');

  return `${HEADER}

:root {
${renderColorVariables(light)}
${staticVariables}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
${darkVariables}
  }
}

:root[data-theme='dark'] {
${darkVariables}
}
`;
}

/** @param {Tokens} tokens */
export function renderThemeCss(tokens) {
  const colorNames = Object.keys(tokens.color.light);
  const colorBlock = colorNames.map((name) => `  --color-${name}: var(--${name});`).join('\n');

  const typeBlock = Object.entries(tokens.typography.scale)
    .flatMap(([name, step]) => {
      const lines = [
        `  --text-${name}: ${step.size};`,
        `  --text-${name}--line-height: ${step.lineHeight};`,
        `  --text-${name}--font-weight: ${step.weight};`,
      ];
      if (step.letterSpacing) {
        lines.push(`  --text-${name}--letter-spacing: ${step.letterSpacing};`);
      }
      return lines;
    })
    .join('\n');

  const radiusBlock = Object.entries(tokens.radius)
    .map(([name, value]) => `  --radius-${name}: ${value};`)
    .join('\n');

  const shadowBlock = Object.entries(tokens.shadow.light)
    .map(([name, value]) => `  --shadow-${name}: ${value};`)
    .join('\n');

  const breakpointBlock = Object.entries(tokens.breakpoint)
    .map(([name, value]) => `  --breakpoint-${name}: ${value};`)
    .join('\n');

  const containerBlock = Object.entries(tokens.container)
    .map(([name, value]) => `  --container-${name}: ${value};`)
    .join('\n');

  const weightNames = { 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold' };
  const weightBlock = [
    ...new Set(Object.values(tokens.typography.scale).map((step) => step.weight)),
  ]
    .map((weight) => `  --font-weight-${weightNames[weight] ?? weight}: ${weight};`)
    .join('\n');

  return `${HEADER}

@theme inline {
${colorBlock}
}

@theme {
  --font-sans: ${tokens.typography.fontFamily.sans};
  --font-mono: ${tokens.typography.fontFamily.mono};
  --spacing: ${tokens.spacing.unit};
${weightBlock}
${typeBlock}
${radiusBlock}
${shadowBlock}
${breakpointBlock}
${containerBlock}
}
`;
}

/** @param {Tokens} tokens */
export function renderAll(tokens) {
  for (const [name, value] of Object.entries(tokens.color.light)) {
    if (!value.startsWith('#')) {
      throw new Error(`tokens.json: colour "${name}" must be a hex value, got "${value}"`);
    }
  }

  const lightShadows = Object.keys(tokens.shadow.light);
  const darkShadows = Object.keys(tokens.shadow.dark);
  if (
    lightShadows.length !== darkShadows.length ||
    lightShadows.some((name, index) => darkShadows[index] !== name)
  ) {
    throw new Error(
      'tokens.json: light and dark themes must declare the same shadow roles in the same order',
    );
  }

  return {
    'tokens.css': renderTokensCss(tokens),
    'theme.css': renderThemeCss(tokens),
  };
}

const isDirectRun = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  /** @type {Tokens} */
  const tokens = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
  const files = renderAll(tokens);
  const check = process.argv.includes('--check');
  let stale = 0;

  for (const [fileName, content] of Object.entries(files)) {
    const target = fileName === 'tokens.css' ? TOKENS_CSS_PATH : THEME_CSS_PATH;
    if (check) {
      const current = readFileSync(target, 'utf8');
      if (current !== content) {
        stale += 1;
        console.error(`${fileName} is stale. Run: npm run design:tokens`);
      }
    } else {
      writeFileSync(target, content);
      console.log(`wrote design/${fileName}`);
    }
  }

  if (check && stale > 0) {
    process.exit(1);
  }
}
