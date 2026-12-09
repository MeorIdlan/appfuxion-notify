import { Link } from 'react-router';

import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui/button';

export function NotFoundPage() {
  return (
    <div className="mx-auto flex w-full max-w-page flex-col items-start gap-4 py-12">
      <p className="text-caption font-medium uppercase text-ink-subtle">404</p>
      <h1 className="text-title text-ink">This page does not exist</h1>
      <p className="max-w-prose text-body text-ink-muted">
        The address you opened is not part of the dashboard. The campaign list and the new campaign
        form are both one click away.
      </p>
      <Button asChild variant="outline">
        <Link to="/">
          <Icon name="arrow-left" size="sm" />
          Back to the overview
        </Link>
      </Button>
    </div>
  );
}
