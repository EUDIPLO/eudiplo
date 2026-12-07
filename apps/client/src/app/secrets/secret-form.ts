import type { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import {
  CLIENT_SECRET_FIELD,
  KMS_CONFIG_KIND,
  KMS_CREDENTIAL_PATHS,
  STATUS_LIST_PUBLICATION_SECRET_FIELD,
} from '@eudiplo/config-format/secret-fields.js';
import { RESERVED_SECRET_IDS } from '@eudiplo/config-format/secret-ids.js';
import type { CreateSecretDto, SecretResponseDto } from '@eudiplo/sdk-core';

import { ISSUANCE_READ_ROLES, SHARED_READ_ROLES } from '../services/resource-roles';
import type { Role } from '../services/role-grants';

/** A field that may use a secret, as `<Kind>:<path>`. */
export type SecretField = SecretResponseDto['uses'][number];

/** Where the value of a secret comes from. */
export type SecretSourceType = SecretResponseDto['source']['type'];

/** The fields that take a secret, with the name the page shows for each. */
const fieldLabels: Record<SecretField, string> = {
  'WebhookEndpoint:auth.config.value': 'Webhook endpoint: API key',
  'AttributeProvider:auth.config.value': 'Attribute provider: API key',
  'IssuanceConfig:authorizationServers.*.upstream.clientSecret':
    'Chained authorization server: upstream client secret',
  'Client:secret': 'API client: client secret',
  'Tenant:statusListPublication.secretAccessKey': 'Status list publication: secret access key',
  'KmsConfig:providers.*.vaultToken': 'KMS provider (Vault): token',
  'KmsConfig:providers.*.secretAccessKey': 'KMS provider (AWS KMS): secret access key',
  'KmsConfig:providers.*.auth.token': 'KMS provider (HTTP): bearer token',
  'KmsConfig:providers.*.auth.clientSecret': 'KMS provider (HTTP): client secret',
  'KmsConfig:providers.*.clientSecret': 'KMS provider (CSC): client secret',
  'KmsConfig:providers.*.sad': 'KMS provider (CSC): signature activation data',
  'KmsConfig:providers.*.authorizeAuthData.*.value': 'KMS provider (CSC): authorization data',
};

/** Every field that may use a secret, in the order the form offers them. */
export const SECRET_FIELDS = Object.keys(fieldLabels) as SecretField[];

/** The fields that can name a secret today; the backend does not resolve one for the others yet. */
const NAMEABLE_FIELDS: readonly SecretField[] = [
  'WebhookEndpoint:auth.config.value',
  'AttributeProvider:auth.config.value',
  'IssuanceConfig:authorizationServers.*.upstream.clientSecret',
  CLIENT_SECRET_FIELD as SecretField,
  STATUS_LIST_PUBLICATION_SECRET_FIELD as SecretField,
  // Every credential of a tenant's own KMS provider, except the PIN of a pkcs11 provider, which
  // only the global kms.json holds.
  ...KMS_CREDENTIAL_PATHS.filter((path) => path !== 'providers.*.pin').map(
    (path) => `${KMS_CONFIG_KIND}:${path}` as SecretField
  ),
];

/** Whether the field can name a secret today; the backend resolves none for the others yet. */
export function canNameSecret(field: string): boolean {
  return (NAMEABLE_FIELDS as readonly string[]).includes(field);
}

/**
 * Fields whose value goes to no address with an origin: an API client secret is only compared
 * with the one a client signs in with. A secret for one of them must allow any address, or the
 * backend refuses every use.
 */
export const FIELDS_WITHOUT_ORIGIN: readonly SecretField[] = [CLIENT_SECRET_FIELD as SecretField];

/** Shown with a field that cannot name a secret yet, wherever the chosen fields are listed. */
export const CANNOT_NAME_YET = 'Cannot name a secret yet';

/**
 * The fields as the form offers them: those that can name a secret first, then the others. A
 * group without fields is left out, so the select shows no empty heading.
 */
export function secretFieldGroups(
  fields: readonly SecretField[] = SECRET_FIELDS
): { label: string; fields: SecretField[] }[] {
  return [
    {
      label: 'Can name a secret',
      fields: fields.filter((field) => NAMEABLE_FIELDS.includes(field)),
    },
    {
      label: CANNOT_NAME_YET,
      fields: fields.filter((field) => !NAMEABLE_FIELDS.includes(field)),
    },
  ].filter((group) => group.fields.length > 0);
}

/** The fields as the form offers them, grouped by {@link secretFieldGroups}. */
export const SECRET_FIELD_GROUPS: readonly { label: string; fields: SecretField[] }[] =
  secretFieldGroups();

/** The name the page shows for a field; a field this client does not know shows as it is. */
export function secretFieldLabel(field: string): string {
  return fieldLabels[field as SecretField] ?? field;
}

/**
 * The field's name where only text shows it, such as the closed select or a list badge: a field
 * that cannot name a secret yet says so, as its group in the select does.
 */
export function secretFieldText(field: string): string {
  const label = secretFieldLabel(field);
  return canNameSecret(field) ? label : `${label} (${CANNOT_NAME_YET.toLowerCase()})`;
}

export const SOURCE_LABELS: Record<SecretSourceType, string> = {
  stored: 'Stored value',
  env: 'Environment variable',
  vault: 'Vault',
};

/** The most origins a secret can name, as the backend allows. */
export const MAX_DESTINATIONS = 20;

/** A secret ID: lowercase letters, digits, `_` and `-`, at most 63 characters. */
export const SECRET_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * Refuses an ID that is a route word of the secrets pages, saying why, before the backend does.
 * `edit` is no such word, since `/secrets/edit` and `/secrets/edit/edit` still match `:id`.
 */
export const secretIdRouteValidator: ValidatorFn = (
  control: AbstractControl
): ValidationErrors | null => {
  const value = (control.value as string | null) ?? '';
  return RESERVED_SECRET_IDS.includes(value)
    ? {
        reserved: `"${value}" cannot be an ID: /secrets/${value} opens the create form, so the secret would have no page`,
      }
    : null;
};

/** An environment variable name the backend accepts. */
export const ENV_NAME_PATTERN = /^[A-Z0-9_]{1,255}$/;

/** A Vault KV mount the backend accepts: one path segment. */
export const VAULT_SEGMENT_PATTERN = /^[A-Za-z0-9._~+=,:-]+$/;

/** A path below the mount: segments separated by single `/`, none at the start or end. */
export const VAULT_PATH_PATTERN = /^[A-Za-z0-9._~+=,:-]+(?:\/[A-Za-z0-9._~+=,:-]+)*$/;

/** A key inside a Vault secret. */
export const VAULT_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

/** Shown on every secrets page: which fields can name a secret. */
export const SECRET_USE_NOTICE =
  "Webhook endpoints and attribute providers can name a secret as their API key, a chained authorization server as its upstream client secret, the tenant's own KMS providers as their credentials, the status list publication target as its secret access key, and an API client as its client secret (only with the built-in authorization server). EUDIPLO then checks the fields and origins of the secret.";

/**
 * The origin `text` names, normalized (`https://CRM.example:443` gives `https://crm.example`),
 * or undefined when it is no origin: `http` or `https` with no path, credentials, query or
 * fragment. Mirrors `originOf` in the backend's `tenant-secret.ts`.
 */
export function originOf(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const onlyOrigin =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.pathname === '/' &&
    url.username === '' &&
    url.password === '' &&
    // Also an empty query or fragment, which URL reads as none.
    !/[?#]/.test(text);
  return onlyOrigin ? url.origin : undefined;
}

/**
 * Refuses `Client:secret` together with another field, as the backend does: a client secret must
 * allow any address, so another field could send it wherever whoever writes that field chooses.
 */
export const clientSecretAloneValidator: ValidatorFn = (
  control: AbstractControl
): ValidationErrors | null => {
  const uses = (control.value as string[] | null) ?? [];
  return uses.includes('Client:secret') && uses.length > 1
    ? {
        clientSecretAlone:
          'A secret for an API client secret can be used by no other field: whoever writes that field could send it anywhere and sign in as the client',
      }
    : null;
};

/** Accepts an empty field or an origin such as `https://crm.example`. */
export const originValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = (control.value as string | null)?.trim();
  if (!value || originOf(value)) return null;
  return { origin: 'Write scheme, host and port only, for example https://crm.example' };
};

/**
 * A secret as the API returns it, without its value. `usedBy` comes with a single secret only:
 * the resources of the tenant that name it.
 */
export type Secret = SecretResponseDto;

/**
 * A resource that names a secret: its kind, its ID (for an issuance configuration, the ID of the
 * authorization server in it) and `description`, such as `webhook endpoint 'shop'`.
 */
export type SecretUse = NonNullable<SecretResponseDto['usedBy']>[number];

/** The resources that name a secret in a sentence, such as `webhook endpoint 'shop', …`. */
export function secretUsesText(usedBy: readonly SecretUse[]): string {
  return usedBy.map((use) => use.description).join(', ');
}

/**
 * The page of a resource that names a secret, with the roles its route needs (`data.role` in
 * `app.routes.ts`). An authorization server has no page of its own: Issuer Settings shows it; a
 * KMS provider is shown on the KMS Providers page, and the status list publication target of the
 * tenant belongs to the Status List Settings page.
 */
export function secretUsePage(use: SecretUse): { link: string[]; roles: Role[] } | undefined {
  switch (use.kind) {
    case 'WebhookEndpoint':
      return { link: ['/webhook-endpoints', use.id], roles: SHARED_READ_ROLES };
    case 'AttributeProvider':
      return { link: ['/attribute-providers', use.id], roles: ISSUANCE_READ_ROLES };
    case 'IssuanceConfig':
      return { link: ['/issuance-config'], roles: ISSUANCE_READ_ROLES };
    case 'KmsConfig':
      // The KMS Providers page shows which credential names a secret only with keys:export,
      // which includes keys:manage, one of the roles its route needs.
      return { link: ['/kms'], roles: ['keys:export'] };
    case 'Client':
      return { link: ['/clients', use.id], roles: ['clients:manage'] };
    case 'Tenant':
      return { link: ['/status-list-config'], roles: ISSUANCE_READ_ROLES };
    default:
      // A kind this client does not know shows as text.
      return undefined;
  }
}

/** Why a secret that resources name cannot be deleted, worded as the backend refuses it. */
export function secretInUseMessage(id: string, usedBy: readonly SecretUse[]): string {
  return `Secret "${id}" is used by ${secretUsesText(usedBy)}. Change these first, then delete the secret.`;
}

/**
 * Where a secret may go: the fields that may use it, the origins its value may be sent to, or
 * any address with `allowAnyDestination`. Without either, the value is sent nowhere.
 */
export interface SecretReach {
  uses: readonly string[];
  destinations?: readonly string[] | null;
  allowAnyDestination?: boolean;
}

/**
 * Whether `next` lets the value go where `stored` did not: a field more, or, unless `stored`
 * already allowed any address, any address now or an origin more. Removing origins narrows.
 * The backend then refuses to keep the stored value without it being sent again, so the form
 * asks for it. Mirrors `widens` in the backend's `tenant-secret.ts`.
 */
export function widens(stored: SecretReach, next: SecretReach): boolean {
  if (next.uses.some((field) => !stored.uses.includes(field))) return true;
  if (stored.allowAnyDestination) return false;
  if (next.allowAnyDestination) return true;
  const before = (stored.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  const after = (next.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  return after.some((origin) => !before.includes(origin));
}

/**
 * Whether `next` takes away something the entries that name the secret may rely on: a field,
 * an origin, or any address. The backend allows it, but such an entry may then stop sending
 * its API key, so the form asks first.
 */
export function narrows(stored: SecretReach, next: SecretReach): boolean {
  if (stored.uses.some((field) => !next.uses.includes(field))) return true;
  if (stored.allowAnyDestination) return !next.allowAnyDestination;
  if (next.allowAnyDestination) return false;
  const after = (next.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  return (stored.destinations ?? [])
    .map((entry) => originOf(entry) ?? entry)
    .some((origin) => !after.includes(origin));
}

/**
 * Why a field that names `secret` and sends its value to `url` is refused, or undefined when it
 * is not. A field of {@link FIELDS_WITHOUT_ORIGIN} has no URL: its secret must allow any address.
 * Mirrors `useRefusal` in the backend's `tenant-secret.ts`.
 */
export function secretUseRefusal(secret: Secret, field: string, url: string): string | undefined {
  if (!(secret.uses as readonly string[]).includes(field)) {
    return `Secret "${secret.id}" may not be used by this field: its uses do not list it. Edit the secret first.`;
  }
  if (secret.allowAnyDestination) return undefined;
  if ((FIELDS_WITHOUT_ORIGIN as readonly string[]).includes(field)) {
    return `Secret "${secret.id}" must allow any address: ${secretFieldLabel(field)} is sent to no address with an origin. Edit the secret first.`;
  }
  const allowed = (secret.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  if (allowed.length === 0) {
    return `Secret "${secret.id}" lists no origins and does not allow any address, so it is sent nowhere. Edit the secret first.`;
  }
  const origin = urlOrigin(url);
  // Without a URL yet there is nothing to compare; the URL field says what is missing.
  if (origin === undefined || allowed.includes(origin)) return undefined;
  return `Secret "${secret.id}" may be sent only to ${allowed.join(', ')}, not to ${origin}.`;
}

/**
 * Why the form needs a value: for a new secret, for a secret that had no stored value, or for
 * a stored value that may now reach a field or origin it could not. Undefined when an empty field keeps the value.
 */
export type ValueRequirement = 'new' | 'no-stored-value' | 'widened' | undefined;

export function valueRequirement(
  loaded: Secret | undefined,
  next: SecretReach & { type: SecretSourceType }
): ValueRequirement {
  if (next.type !== 'stored') return undefined;
  if (!loaded) return 'new';
  if (loaded.source.type !== 'stored') return 'no-stored-value';
  return widens(loaded, next) ? 'widened' : undefined;
}

/** What the source fields of the form hold. */
export interface SourceFormValue {
  type: SecretSourceType;
  value: string;
  name: string;
  mount: string;
  path: string;
  key: string;
  version: number | null;
}

/** The source of a request; an empty stored value is left out, which keeps the stored one. */
export function sourcePayload(source: SourceFormValue): CreateSecretDto['source'] {
  switch (source.type) {
    case 'env':
      return { type: 'env', name: source.name.trim() };
    case 'vault':
      return {
        type: 'vault',
        mount: source.mount.trim(),
        path: source.path.trim(),
        key: source.key.trim(),
        ...(source.version ? { version: source.version } : {}),
      };
    default:
      // The update request takes a stored source without a value; the create form requires one.
      return (
        source.value ? { type: 'stored', value: source.value } : { type: 'stored' }
      ) as CreateSecretDto['source'];
  }
}

/** Question to confirm before a secret is deleted, on its list and on its page. */
export function secretDeleteConfirmation(secret: Pick<SecretResponseDto, 'id' | 'source'>): string {
  const value =
    secret.source.type === 'stored'
      ? ' Its stored value is deleted with it.'
      : ' The value at its source stays where it is.';
  return `Delete secret "${secret.id}"?${value} This cannot be undone.`;
}

/** The origin of a URL a value is sent to, such as an endpoint; undefined while it is no URL. */
export function urlOrigin(url: string): string | undefined {
  try {
    return url.trim() ? new URL(url.trim()).origin : undefined;
  } catch {
    return undefined;
  }
}
