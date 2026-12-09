import { Link } from 'react-router';

import { Icon } from '@/components/Icon';
import { StateMessage } from '@/components/StateMessage';
import { Button } from '@/components/ui/button';

export function NotFoundPage() {
  return (
    <div className="mx-auto w-full max-w-page">
      <p className="text-caption font-medium uppercase text-ink-subtle">404</p>
      <h1 className="mt-1 text-title text-ink">This page does not exist</h1>
      <StateMessage
        icon="search"
        title="Nothing lives at this address"
        description="The address you opened is not part of the dashboard. The campaign list and the new campaign form are both one click away."
        action={
          <>
            <Button variant="outline" asChild>
              <Link to="/campaigns">
                <Icon name="layers" size="sm" />
                Campaigns
              </Link>
            </Button>
            <Button asChild>
              <Link to="/campaigns/new">
                <Icon name="plus" size="sm" />
                New campaign
              </Link>
            </Button>
          </>
        }
      />
    </div>
  );
}
