import type { MatSnackBar } from '@angular/material/snack-bar';

import type { AuthMode } from '../services/frontend-config.service';
import { openErrorSnackBar } from '../utils/error-snackbar';

/** What the list and the tenant page need of a tenant to ask before deleting it. */
export interface TenantToDelete {
  id: string;
  name?: string;
}

/** What happens to people and clients at the identity provider; nothing with built-in accounts. */
const IDENTITY_PROVIDER_NOTE: Record<AuthMode, string> = {
  builtin: '',
  keycloak:
    'Its API clients and the user accounts EUDIPLO created, from version 12.0 on, are deleted in Keycloak. Other users, and those who have roles in other applications there or manage tenants, keep their account and only lose this tenant.',
  generic:
    'Its users and API clients keep their accounts and tenant claim at your identity provider: remove the claim there.',
};

/**
 * Question before a tenant is deleted, on its list and on its page. Names are not unique and
 * may differ from the ID, so it names the ID and asks for it to be typed. The backend deletes
 * everything that belongs to the tenant in one request. `authMode` is null while it is unknown.
 */
export function tenantDeleteQuestion(tenant: TenantToDelete, authMode: AuthMode | null): string {
  const name =
    tenant.name && tenant.name !== tenant.id ? `"${tenant.name}" (${tenant.id})` : `"${tenant.id}"`;
  const identities =
    authMode === null
      ? 'With Keycloak, its API clients and the user accounts EUDIPLO created, from version 12.0 on, are deleted there too. Other users, and those who have roles in other applications there or manage tenants, keep their account and only lose this tenant.'
      : IDENTITY_PROVIDER_NOTE[authMode];
  const clients = authMode === 'generic' ? '' : ' API clients,';
  return [
    `Delete tenant ${name} and all its data?`,
    `Its key chains, configurations,${clients} sessions, status lists and trust lists are deleted, and verifiers can no longer fetch the status lists of credentials it issued.`,
    ...(identities ? [identities] : []),
    'This cannot be undone.',
    `Type the tenant ID "${tenant.id}" to confirm.`,
  ].join('\n\n');
}

/**
 * Asks for the tenant ID before a delete. Returns whether the user typed it; says so when the
 * typed text is another one, and nothing when the user cancelled.
 */
export function confirmTenantDelete(
  snackBar: MatSnackBar,
  tenant: TenantToDelete,
  authMode: AuthMode | null
): boolean {
  const typed = prompt(tenantDeleteQuestion(tenant, authMode));
  if (typed === null) return false;
  if (typed.trim() !== tenant.id) {
    openErrorSnackBar(
      snackBar,
      `The ID you typed is not "${tenant.id}". The tenant was not deleted.`
    );
    return false;
  }
  return true;
}
