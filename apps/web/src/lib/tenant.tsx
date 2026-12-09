import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export const TENANT_STORAGE_KEY = 'notify.tenant';

/**
 * The seeded developer tenants, offered as hints in the tenant field. They are not the
 * authoritative list — the API resolves any tenant id or slug the header names — but a
 * dashboard whose every screen is scoped by a value the operator must retype is unusable.
 */
export const KNOWN_TENANTS = ['northwind-retail', 'acme-airlines'] as const;

interface TenantContextValue {
  tenantId: string;
  setTenantId: (value: string) => void;
}

const TenantContext = createContext<TenantContextValue | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const [tenantId, setState] = useState(
    () => window.localStorage.getItem(TENANT_STORAGE_KEY) ?? '',
  );

  const setTenantId = useCallback((value: string) => {
    const trimmed = value.trim();
    setState(trimmed);

    if (trimmed.length > 0) {
      window.localStorage.setItem(TENANT_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(TENANT_STORAGE_KEY);
    }
  }, []);

  const value = useMemo(() => ({ tenantId, setTenantId }), [tenantId, setTenantId]);

  return <TenantContext.Provider value={value}>{children}</TenantContext.Provider>;
}

// The provider and its hook are one module by design: the context is private to this file.
// eslint-disable-next-line react-refresh/only-export-components
export function useTenant(): TenantContextValue {
  const context = useContext(TenantContext);

  if (context === null) {
    throw new Error('useTenant must be used inside a TenantProvider');
  }

  return context;
}
