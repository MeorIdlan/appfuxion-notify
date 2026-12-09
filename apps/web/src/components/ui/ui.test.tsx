import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Alert } from './alert';
import { Badge } from './badge';
import { Button } from './button';
import { Input } from './input';

/**
 * The ui layer is shadcn's structure on this project's tokens. These assertions pin the two
 * rules that make that true: a tone reads as its own text on its own tint, and a control
 * keeps its 44px target.
 */
describe('ui primitives', () => {
  it('renders the primary action on the accent pair', () => {
    render(<Button>Create campaign</Button>);

    const button = screen.getByRole('button', { name: 'Create campaign' });

    expect(button.className).toContain('bg-accent');
    expect(button.className).toContain('text-accent-ink');
    expect(button.className).toContain('min-h-11');
  });

  it('pairs a badge tone with its tint, and its ink only with a solid fill', () => {
    const { rerender } = render(<Badge tone="success">Delivered</Badge>);
    let badge = screen.getByText('Delivered');

    expect(badge.className).toContain('text-success');
    expect(badge.className).toContain('bg-success-surface');
    expect(badge.className).not.toContain('text-success-ink');

    rerender(
      <Badge tone="success" variant="solid">
        Delivered
      </Badge>,
    );
    badge = screen.getByText('Delivered');

    expect(badge.className).toContain('bg-success');
    expect(badge.className).toContain('text-success-ink');
  });

  it('announces an alert as an alert and leads with the tone icon', () => {
    render(
      <Alert tone="danger">
        <p>8 rows are missing an email or phone number.</p>
      </Alert>,
    );

    const alert = screen.getByRole('alert');

    expect(alert).toHaveTextContent('8 rows are missing an email or phone number.');
    expect(alert.querySelector('svg')).not.toBeNull();
  });

  it('keeps an invalid field on the danger border', () => {
    render(<Input aria-invalid aria-label="Campaign name" />);

    expect(screen.getByLabelText('Campaign name').className).toContain(
      'aria-invalid:border-danger',
    );
  });
});
