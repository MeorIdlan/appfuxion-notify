import { useId } from 'react';

import { KNOWN_TENANTS, useTenant } from '@/lib/tenant';

/**
 * The tenant seam in the UI (FR-8): every request is scoped by this value, so it sits in the
 * shell rather than inside one form. The datalist is a hint, not a contract — the API
 * resolves any id or slug.
 */
export function TenantField() {
  const { tenantId, setTenantId } = useTenant();
  const listId = useId();

  return (
    <div className="flex min-w-0 items-center gap-2">
      <label htmlFor={`${listId}-input`} className="text-caption whitespace-nowrap text-ink-muted">
        Tenant
      </label>
      <input
        id={`${listId}-input`}
        list={listId}
        value={tenantId}
        onChange={(event) => {
          setTenantId(event.target.value);
        }}
        placeholder="id or slug"
        autoComplete="off"
        spellCheck={false}
        className="h-11 w-full min-w-0 rounded-md border border-border-strong bg-surface-raised px-2 text-body text-ink placeholder:text-ink-subtle hover:border-ink-muted sm:w-44"
      />
      <datalist id={listId}>
        {KNOWN_TENANTS.map((tenant) => (
          <option key={tenant} value={tenant} />
        ))}
      </datalist>
    </div>
  );
}
