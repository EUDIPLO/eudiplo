import type { CredentialStatusDto } from '@eudiplo/sdk-core';

export const STATUS_VALID = 0;
export const STATUS_REVOKED = 1;
export const STATUS_SUSPENDED = 2;

/** A status the client can set: valid (reinstate), revoked or suspended. */
export type CredentialStatusValue =
  typeof STATUS_VALID | typeof STATUS_REVOKED | typeof STATUS_SUSPENDED;

/**
 * The credentials of one credential configuration in a session, with the
 * changes `POST /session/revoke` accepts for all of them at once.
 */
export interface CredentialStatusGroup {
  credentialConfigurationId: string;
  entries: CredentialStatusDto[];
  /** Number of entries per status value, in ascending order of the value. */
  counts: { status: number; count: number }[];
  /** The most recent recorded change of an entry; absent while none recorded one. */
  lastChange?: {
    at: string;
    status: number;
    statusListId: string;
    index: number;
    reason?: string;
    comment?: string;
    /** Why the change was made, for every cause but a direct API call. */
    cause?: string;
    /** Who made the change, as the activity log names actors. */
    by?: string;
  };
  /** Some entry is not revoked yet. */
  canRevoke: boolean;
  /** No entry is revoked, every list has at least 2 bits and some entry is not suspended. */
  canSuspend: boolean;
  /** No entry is revoked and some entry is not valid. */
  canReinstate: boolean;
}

export function statusLabel(status: number): string {
  switch (status) {
    case STATUS_VALID:
      return 'valid';
    case STATUS_REVOKED:
      return 'revoked';
    case STATUS_SUSPENDED:
      return 'suspended';
    default:
      return `status ${status}`;
  }
}

/**
 * Group status entries by credential configuration. Revocation is final, so a
 * group with a revoked entry can only be revoked further: the backend rejects
 * suspending or reinstating it.
 */
export function groupCredentialStatus(entries: CredentialStatusDto[]): CredentialStatusGroup[] {
  const byConfiguration = new Map<string, CredentialStatusDto[]>();
  for (const entry of entries) {
    const group = byConfiguration.get(entry.credentialConfigurationId) ?? [];
    group.push(entry);
    byConfiguration.set(entry.credentialConfigurationId, group);
  }
  return [...byConfiguration].map(([credentialConfigurationId, group]) => {
    const counts = new Map<number, number>();
    for (const entry of group) {
      counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1);
    }
    const anyRevoked = counts.has(STATUS_REVOKED);
    return {
      credentialConfigurationId,
      entries: group,
      counts: [...counts].sort(([a], [b]) => a - b).map(([status, count]) => ({ status, count })),
      lastChange: latestChange(group),
      canRevoke: group.some((entry) => entry.status !== STATUS_REVOKED),
      canSuspend:
        !anyRevoked &&
        group.every((entry) => entry.bits >= 2) &&
        group.some((entry) => entry.status !== STATUS_SUSPENDED),
      canReinstate: !anyRevoked && group.some((entry) => entry.status !== STATUS_VALID),
    };
  });
}

function latestChange(entries: CredentialStatusDto[]): CredentialStatusGroup['lastChange'] {
  let latest: CredentialStatusGroup['lastChange'];
  for (const entry of entries) {
    const { statusUpdatedAt, status, statusListId, index, reason, comment, cause } = entry;
    if (statusUpdatedAt && (!latest || Date.parse(statusUpdatedAt) > Date.parse(latest.at))) {
      latest = {
        at: statusUpdatedAt,
        status,
        statusListId,
        index,
        ...(reason && { reason }),
        ...(comment && { comment }),
        ...(cause && cause !== 'api' && { cause: CAUSE_LABELS[cause] ?? cause }),
        ...(changedByLabel(entry) && { by: changedByLabel(entry) }),
      };
    }
  }
  return latest;
}

/**
 * The reason codes the backend accepts by default (`STATUS_CHANGE_REASONS`),
 * with labels. An operator may configure other codes; the backend then
 * refuses the ones it does not know with a message naming the allowed ones.
 */
export const STATUS_CHANGE_REASONS: readonly { value: string; label: string }[] = [
  { value: 'subject_request', label: 'Requested by the holder' },
  { value: 'subscriber_request', label: 'Requested by the subscriber' },
  { value: 'attribute_invalid', label: 'Attribute no longer valid' },
  { value: 'source_changed', label: 'Authentic source changed' },
  { value: 'fraud', label: 'Fraud' },
  { value: 'security_compromise', label: 'Security compromise' },
  { value: 'policy_non_compliance', label: 'Policy non-compliance' },
  { value: 'wallet_revoked', label: 'Wallet revoked' },
  { value: 'legal_requirement', label: 'Legal requirement' },
  { value: 'other', label: 'Other' },
];

/** The label of a reason code; the code itself when it is not a default one. */
export function reasonLabel(reason: string): string {
  return STATUS_CHANGE_REASONS.find((r) => r.value === reason)?.label ?? reason;
}

/** What caused a change other than a direct API call. */
const CAUSE_LABELS: Record<string, string> = {
  active_credentials: 'Replaced by a newer credential',
  wallet_unit_revoked: 'Wallet unit revoked',
  disclosure_policy_changed: 'Disclosure policy changed',
  bulk_revocation: 'Bulk revocation',
  reconcile: 'Re-applied from the event register',
};

/** "User alice via web-client", "API Client ops" or "System", like the activity log. */
function changedByLabel(entry: CredentialStatusDto): string | undefined {
  const by = entry.changedBy;
  if (!by) return undefined;
  if (by.type === 'system') return 'System';
  if (by.type === 'user') {
    const user = `User ${by.id ?? ''}`.trim();
    return by.display ? `${user} via ${by.display}` : user;
  }
  return `API Client ${by.id ?? ''}`.trim();
}
