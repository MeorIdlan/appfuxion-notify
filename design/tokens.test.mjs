import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { renderAll } from './generate.mjs';

const tokens = JSON.parse(readFileSync(new URL('./tokens.json', import.meta.url), 'utf8'));

function channelToLinear(channel) {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const normalized = hex.replace('#', '');
  assert.equal(normalized.length, 6, `expected a 6-digit hex colour, got "${hex}"`);
  const [r, g, b] = [0, 2, 4].map((offset) =>
    Number.parseInt(normalized.slice(offset, offset + 2), 16),
  );
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function contrastRatio(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('committed CSS matches tokens.json', () => {
  const generated = renderAll(tokens);

  for (const [fileName, content] of Object.entries(generated)) {
    const committed = readFileSync(new URL(`./${fileName}`, import.meta.url), 'utf8');
    assert.equal(
      committed.replaceAll('\r\n', '\n'),
      content,
      `design/${fileName} is stale. Run: npm run design:tokens`,
    );
  }
});

test('light and dark themes declare the same colour roles', () => {
  assert.deepEqual(Object.keys(tokens.color.light), Object.keys(tokens.color.dark));
});

test('light and dark themes declare the same shadow roles', () => {
  assert.deepEqual(Object.keys(tokens.shadow.light), Object.keys(tokens.shadow.dark));
  for (const theme of ['light', 'dark']) {
    for (const [name, value] of Object.entries(tokens.shadow[theme])) {
      assert.ok(value.length > 0, `shadow "${name}" (${theme}) is empty`);
    }
  }
});

test('every colour role is a hex value', () => {
  for (const theme of ['light', 'dark']) {
    for (const [name, value] of Object.entries(tokens.color[theme])) {
      assert.match(value, /^#[0-9a-fA-F]{6}$/, `${theme}.${name} must be a 6-digit hex colour`);
    }
  }
});

test('every declared contrast pair passes WCAG 2.1 AA in both themes', () => {
  assert.ok(tokens.contrastPairs.length >= 8, 'expected at least eight contrast pairs');

  for (const pair of tokens.contrastPairs) {
    for (const theme of ['light', 'dark']) {
      const foreground = tokens.color[theme][pair.fg];
      const background = tokens.color[theme][pair.bg];
      assert.ok(foreground, `unknown colour role "${pair.fg}"`);
      assert.ok(background, `unknown colour role "${pair.bg}"`);

      const ratio = contrastRatio(foreground, background);
      assert.ok(
        ratio >= pair.min,
        `${pair.label} (${theme}): ${ratio.toFixed(2)}:1 is below ${pair.min}:1`,
      );
    }
  }
});

test('every type step declares size, line height and weight', () => {
  for (const [name, step] of Object.entries(tokens.typography.scale)) {
    assert.match(step.size, /rem|px/, `type step "${name}" has no size`);
    assert.match(step.lineHeight, /rem|px/, `type step "${name}" has no line height`);
    assert.match(step.weight, /^\d{3}$/, `type step "${name}" has no weight`);
  }
});
