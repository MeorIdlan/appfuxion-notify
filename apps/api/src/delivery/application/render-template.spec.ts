import { describe, expect, it } from 'vitest';

import { renderTemplate } from './render-template.js';

describe('renderTemplate', () => {
  it('substitutes the placeholders an ingest can guarantee', () => {
    expect(
      renderTemplate('Hello {{recipientId}}, your order is ready', { recipientId: 'r-42' }),
    ).toBe('Hello r-42, your order is ready');
  });

  it('leaves an unknown placeholder visible instead of rendering undefined', () => {
    expect(renderTemplate('Hi {{ firstName }}', { recipientId: 'r-42' })).toBe(
      'Hi {{ firstName }}',
    );
  });

  it('substitutes every occurrence', () => {
    expect(renderTemplate('{{recipientId}} {{recipientId}}', { recipientId: 'r1' })).toBe('r1 r1');
  });
});
