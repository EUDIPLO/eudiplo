import type { AuditLogControllerSearchAuditLogsData, AuditLogResponseDto } from '@eudiplo/sdk-core';

export type AuditActionType = AuditLogResponseDto['actionType'];
export type AuditActorType = AuditLogResponseDto['actorType'];
export type AuditObjectType = NonNullable<
  NonNullable<AuditLogControllerSearchAuditLogsData['query']>['objectType']
>;

/**
 * Accepts only a list that names every action type of the SDK, so the
 * compiler reports an action the backend has added but the page has not.
 */
function everyActionType<const T extends readonly AuditActionType[]>(
  actions: T &
    ([Exclude<AuditActionType, T[number]>] extends [never] ? unknown : 'lists every action type')
): T {
  return actions;
}

/** Every action the backend records; the filters offer all of them. */
export const ACTION_TYPES = everyActionType([
  'tenant_created',
  'tenant_updated',
  'tenant_deleted',
  'tenant_exported',
  'presentation_config_created',
  'presentation_config_updated',
  'presentation_config_deleted',
  'issuance_config_updated',
  'credential_config_created',
  'credential_config_updated',
  'credential_config_deleted',
  'status_list_config_updated',
  'status_list_config_reset',
  'status_list_publication_updated',
  'status_list_publication_removed',
  'status_list_publication_failed',
  'status_list_publication_recovered',
  'credential_status_changed',
  'bulk_revocation_created',
  'webhook_endpoint_created',
  'webhook_endpoint_updated',
  'webhook_endpoint_deleted',
  'webhook_endpoint_signing_secret_generated',
  'webhook_endpoint_resumed',
  'webhook_event_redelivered',
  'oidc_client_created',
  'oidc_client_updated',
  'oidc_client_deleted',
  'oidc_client_subject_key_rotated',
  'oidc_client_secret_added',
  'oidc_client_secret_updated',
  'oidc_client_secret_deleted',
  'attribute_provider_created',
  'attribute_provider_updated',
  'attribute_provider_deleted',
  'federation_trust_anchor_created',
  'federation_trust_anchor_updated',
  'federation_trust_anchor_deleted',
  'issuance_policy_created',
  'issuance_policy_updated',
  'issuance_policy_deleted',
  'config_bundle_exported',
  'config_bundle_imported',
  'config_client_secret_generated',
  'config_resource_detached',
  'config_resource_reattached',
  'config_resource_exported',
  'session_cancelled',
  'presentation_requested',
  'session_config_updated',
  'session_config_reset',
  'legal_hold_set',
  'legal_hold_lifted',
  'deferred_transaction_approved',
  'deferred_transaction_rejected',
  'audit_log_pruned',
  'session_listed',
  'session_read',
  'session_logs_read',
  'session_events_read',
  'session_credential_status_read',
  'event_register_exported',
  'event_register_read',
  'event_register_verified',
  'audit_log_read',
  'access_denied',
  'client_authentication_failed',
  'key_chain_created',
  'key_chain_imported',
  'key_chain_updated',
  'key_chain_deleted',
  'key_chain_rotated',
  'key_chain_retired_key_withdrawn',
  'key_chain_provider_moved',
  'key_chain_exported',
  'trust_list_created',
  'trust_list_updated',
  'trust_list_deleted',
  'client_created',
  'client_updated',
  'client_deleted',
  'client_secret_rotated',
  'user_created',
  'user_updated',
  'user_deleted',
  'session_deleted',
  'refresh_grant_revoked',
  'status_list_created',
  'status_list_updated',
  'status_list_deleted',
  'status_list_reconciled',
  'kms_config_updated',
  'kms_config_reset',
  'secret_created',
  'secret_updated',
  'secret_deleted',
  'cache_cleared',
  'file_uploaded',
]);

export const ACTOR_LABELS: Record<AuditActorType, string> = {
  user: 'User',
  client: 'API Client',
  system: 'System',
};

/** What an entry's action did, as the page shows it. */
export interface ActionDescription {
  /** The object the action is about, such as `credential_config`. */
  object: string;
  /** The verb, such as `created`; empty when the action type has none of the known verbs. */
  verb: string;
  /** For example "Credential Config Created". */
  label: string;
  /** Colour role of the verb. */
  tone: 'tone-success' | 'tone-info' | 'tone-danger' | 'tone-neutral';
  icon: string;
}

/** The verbs action types end with, with their colour and icon. */
const verbs: Record<string, { tone: ActionDescription['tone']; icon: string }> = {
  created: { tone: 'tone-success', icon: 'add' },
  added: { tone: 'tone-success', icon: 'add' },
  imported: { tone: 'tone-success', icon: 'download' },
  uploaded: { tone: 'tone-success', icon: 'upload_file' },
  generated: { tone: 'tone-success', icon: 'key' },
  updated: { tone: 'tone-info', icon: 'edit' },
  rotated: { tone: 'tone-info', icon: 'autorenew' },
  read: { tone: 'tone-neutral', icon: 'visibility' },
  listed: { tone: 'tone-neutral', icon: 'list' },
  verified: { tone: 'tone-neutral', icon: 'fact_check' },
  reset: { tone: 'tone-info', icon: 'restart_alt' },
  changed: { tone: 'tone-info', icon: 'published_with_changes' },
  reconciled: { tone: 'tone-info', icon: 'sync' },
  reattached: { tone: 'tone-info', icon: 'link' },
  moved: { tone: 'tone-info', icon: 'move_down' },
  resumed: { tone: 'tone-info', icon: 'play_arrow' },
  redelivered: { tone: 'tone-info', icon: 'send' },
  requested: { tone: 'tone-info', icon: 'send' },
  exported: { tone: 'tone-neutral', icon: 'upload' },
  detached: { tone: 'tone-neutral', icon: 'link_off' },
  pruned: { tone: 'tone-neutral', icon: 'auto_delete' },
  cleared: { tone: 'tone-neutral', icon: 'cleaning_services' },
  deleted: { tone: 'tone-danger', icon: 'delete' },
  removed: { tone: 'tone-danger', icon: 'delete' },
  recovered: { tone: 'tone-success', icon: 'check_circle' },
  cancelled: { tone: 'tone-danger', icon: 'block' },
  revoked: { tone: 'tone-danger', icon: 'block' },
  withdrawn: { tone: 'tone-danger', icon: 'key_off' },
  denied: { tone: 'tone-danger', icon: 'gpp_bad' },
  failed: { tone: 'tone-danger', icon: 'lock' },
  set: { tone: 'tone-info', icon: 'gavel' },
  lifted: { tone: 'tone-neutral', icon: 'lock_open' },
  approved: { tone: 'tone-success', icon: 'check' },
  rejected: { tone: 'tone-danger', icon: 'block' },
};

/** Words of object types that are not simply capitalised. */
const words: Record<string, string> = {
  oidc: 'OpenID Connect',
  kms: 'KMS',
  config: 'Config',
};

/** "credential_config" as "Credential Config", "oidc_client" as "OpenID Connect Client". */
export function titleCase(snake: string): string {
  return snake
    .split('_')
    .map((word) => words[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Splits an action type into its object and verb, for any action the backend logs. */
export function describeAction(actionType: string | undefined): ActionDescription {
  if (!actionType) {
    return { object: '', verb: '', label: 'Unknown', tone: 'tone-neutral', icon: 'help' };
  }
  const verb = Object.keys(verbs).find((candidate) => actionType.endsWith(`_${candidate}`));
  if (!verb) {
    return {
      object: actionType,
      verb: '',
      label: titleCase(actionType),
      tone: 'tone-neutral',
      icon: 'history',
    };
  }
  const object = actionType.slice(0, -(verb.length + 1));
  return { object, verb, label: `${titleCase(object)} ${titleCase(verb)}`, ...verbs[verb] };
}

/**
 * The object an action is about: its type without the verb, as the backend's
 * catalog names it (`audit-action-types.ts` checks that convention).
 */
export function objectTypeOf(actionType: string): AuditObjectType | undefined {
  const { object, verb } = describeAction(actionType);
  return verb ? (object as AuditObjectType) : undefined;
}

/** Every object type, each once, in the order of the actions. */
export const OBJECT_TYPES = [...new Set(ACTION_TYPES.map((action) => objectTypeOf(action)!))];
