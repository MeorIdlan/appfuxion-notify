import { CHANNEL_LABELS, CHANNELS, type Channel } from '@appfuxion/shared';
import { useMutation } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { CsvField } from '@/components/CsvField';
import { Icon, type IconName } from '@/components/Icon';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useRecipientCsv } from '@/hooks/useRecipientCsv';
import { ApiError, apiRequest } from '@/lib/api';
import type { Campaign } from '@/lib/campaign';
import { useTenant } from '@/lib/tenant';

const CHANNEL_ICONS: Record<Channel, IconName> = {
  EMAIL: 'mail',
  SMS: 'message',
  PUSH: 'bell',
};

const TEMPLATE_LIMIT = 2000;

type Schedule = 'now' | 'later';

export function NewCampaignPage() {
  const { tenantId } = useTenant();
  const nameId = useId();
  const templateId = useId();
  const scheduleId = useId();

  const [name, setName] = useState('');
  const [channel, setChannel] = useState<Channel>('EMAIL');
  const [template, setTemplate] = useState('');
  const [schedule, setSchedule] = useState<Schedule>('now');
  const [scheduleTime, setScheduleTime] = useState('');
  const [transactional, setTransactional] = useState(false);
  const csv = useRecipientCsv(channel);

  const mutation = useMutation({
    mutationFn: (body: FormData) =>
      apiRequest<Campaign>('/campaigns', { tenantId, method: 'POST', body }),
  });

  const { file, parsing, result } = csv.state;

  const blocker = (() => {
    if (tenantId.length === 0) return 'Set the tenant in the header before creating a campaign.';
    if (name.trim().length === 0) return 'Give the campaign a name.';
    if (template.trim().length === 0) return 'Write the message template.';
    if (schedule === 'later' && scheduleTime.length === 0) return 'Pick the date and time to send.';
    if (file === null) return 'Attach the recipients CSV.';
    if (parsing) return 'Still reading the CSV.';
    if (result !== null && !result.ok) return 'The CSV cannot be used; see the problem above.';
    if (result !== null && result.ok && result.rejected > 0)
      return 'Fix the rejected rows and upload the file again.';
    if (result !== null && result.ok && result.rows === 0)
      return 'The CSV has no recipients to send to.';
    return null;
  })();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (blocker !== null || file === null) {
      return;
    }

    // Metadata first, then the file: the API refuses a body whose file part arrives before
    // name, channel and template, so the order here is part of the contract.
    const body = new FormData();
    body.append('name', name.trim());
    body.append('channel', channel);
    body.append('template', template.trim());

    if (schedule === 'later') {
      body.append('scheduleTime', new Date(scheduleTime).toISOString());
    }

    if (transactional) {
      body.append('transactional', 'true');
    }

    body.append('file', file, file.name);

    mutation.mutate(body);
  };

  const reset = () => {
    mutation.reset();
    setName('');
    setTemplate('');
    setSchedule('now');
    setScheduleTime('');
    setTransactional(false);
    csv.reset();
  };

  if (mutation.data !== undefined) {
    const created = mutation.data;

    return (
      <div className="mx-auto w-full max-w-prose">
        <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns / New</p>
        <h1 className="mt-1 text-title text-ink">Campaign accepted</h1>

        <Alert tone="success" className="mt-6">
          <AlertTitle>{created.name} is queued for delivery</AlertTitle>
          <AlertDescription>
            {created.totalRecipients.toLocaleString('en-US')} recipients,{' '}
            {CHANNEL_LABELS[created.channel]}. Delivery happens in the background, so the counters
            here are not the final ones.
          </AlertDescription>
        </Alert>

        <dl className="mt-6 grid gap-4 rounded-lg border border-border bg-surface-raised p-5 text-body sm:grid-cols-2">
          <div>
            <dt className="text-caption text-ink-muted">Campaign ID</dt>
            <dd className="mt-0.5 font-mono text-mono break-all text-ink">{created.id}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">Status</dt>
            <dd className="mt-0.5 text-ink">{created.status}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">Recipients</dt>
            <dd className="mt-0.5 text-ink tabular-nums">
              {created.totalRecipients.toLocaleString('en-US')}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">Scheduled</dt>
            <dd className="mt-0.5 text-ink">
              {created.scheduleTime === null
                ? 'Sent immediately'
                : new Date(created.scheduleTime).toLocaleString()}
            </dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-wrap gap-2">
          <Button asChild>
            <Link to={`/campaigns/${created.id}`}>
              <Icon name="arrow-right" size="sm" />
              View campaign
            </Link>
          </Button>
          <Button variant="outline" onClick={reset}>
            <Icon name="plus" size="sm" />
            Create another
          </Button>
          <Button variant="ghost" asChild>
            <Link to="/">Back to the overview</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-wide">
      <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns / New</p>
      <h1 className="mt-1 text-title text-ink">New campaign</h1>
      <p className="mt-2 max-w-prose text-body text-ink-muted">
        The recipients file is validated here before it is uploaded, so a bad row never costs a long
        upload.
      </p>

      <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-6">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Campaign</CardTitle>
                <CardDescription>Who it is for and what it says</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-body-strong text-ink">Sending as</span>
                <p className="text-body text-ink-muted">
                  {tenantId.length > 0 ? (
                    <span className="font-mono text-ink">{tenantId}</span>
                  ) : (
                    'No tenant selected'
                  )}{' '}
                  — change it in the header.
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={nameId}>Campaign name</Label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={120}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  placeholder="December restock — email"
                  aria-invalid={name.length > 0 && name.trim().length === 0}
                />
              </div>

              <fieldset className="flex flex-col gap-1.5">
                <legend className="text-body-strong text-ink">Channel</legend>
                <div className="flex flex-wrap gap-2">
                  {CHANNELS.map((option) => (
                    <label
                      key={option}
                      className="has-checked:border-accent has-checked:bg-accent-surface has-checked:text-accent inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-surface-raised px-3 text-body-strong text-ink transition-colors hover:bg-surface-sunken"
                    >
                      <input
                        type="radio"
                        name="channel"
                        value={option}
                        checked={channel === option}
                        onChange={() => {
                          setChannel(option);
                        }}
                        className="sr-only"
                      />
                      <Icon name={CHANNEL_ICONS[option]} size="sm" />
                      {CHANNEL_LABELS[option]}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={templateId}>Message template</Label>
                <Textarea
                  id={templateId}
                  value={template}
                  maxLength={TEMPLATE_LIMIT}
                  onChange={(event) => {
                    setTemplate(event.target.value);
                  }}
                  placeholder="Hi {{firstName}}, the items on your list are back in stock."
                  aria-invalid={template.length > 0 && template.trim().length === 0}
                />
                <p className="text-caption text-ink-subtle">
                  Variables: <code className="font-mono">{'{{firstName}}'}</code>,{' '}
                  <code className="font-mono">{'{{orderDate}}'}</code>. Missing values are sent as
                  they are. {template.length.toLocaleString('en-US')} / {TEMPLATE_LIMIT}.
                </p>
              </div>

              <fieldset className="flex flex-col gap-1.5">
                <legend className="text-body-strong text-ink">Schedule</legend>
                <div className="flex flex-col gap-2">
                  {(['now', 'later'] as const).map((option) => (
                    <label
                      key={option}
                      className="flex min-h-11 cursor-pointer items-center gap-3 text-body text-ink"
                    >
                      <input
                        type="radio"
                        name="schedule"
                        value={option}
                        checked={schedule === option}
                        onChange={() => {
                          setSchedule(option);
                        }}
                        className="size-5 accent-accent"
                      />
                      {option === 'now' ? 'Send now' : 'Schedule for later'}
                    </label>
                  ))}
                </div>
                {schedule === 'later' && (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={scheduleId}>Date and time</Label>
                    <Input
                      id={scheduleId}
                      type="datetime-local"
                      value={scheduleTime}
                      onChange={(event) => {
                        setScheduleTime(event.target.value);
                      }}
                    />
                  </div>
                )}
              </fieldset>

              <label className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={transactional}
                  onChange={(event) => {
                    setTransactional(event.target.checked);
                  }}
                  className="mt-1 size-5 accent-accent"
                />
                <span className="text-body text-ink">
                  Transactional
                  <span className="mt-0.5 block text-caption text-ink-muted">
                    Sends during quiet hours instead of waiting until the morning, for SMS and push.
                  </span>
                </span>
              </label>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Recipients</CardTitle>
                <CardDescription>Validated in the browser before upload</CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <CsvField state={csv.state} onSelect={csv.select} disabled={mutation.isPending} />
            </CardContent>
          </Card>
        </div>

        {mutation.isError && (
          <Alert tone="danger">
            <AlertTitle>The campaign was not created</AlertTitle>
            <AlertDescription>
              {mutation.error instanceof ApiError && mutation.error.isUnknownTenant
                ? `The API does not know the tenant "${tenantId}". Check the header and try again.`
                : mutation.error instanceof Error
                  ? mutation.error.message
                  : 'The request failed.'}
            </AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="text-caption text-ink-muted" aria-live="polite">
            {blocker ??
              `${(result?.ok === true ? result.rows : 0).toLocaleString('en-US')} recipients ready to send.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link to="/">Cancel</Link>
            </Button>
            <Button type="submit" disabled={blocker !== null || mutation.isPending}>
              {mutation.isPending ? 'Creating…' : 'Create campaign'}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
