import type { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import type { CreateSecretDto, SecretResponseDto } from '@eudiplo/sdk-core';

/** A field a secret can be meant for, as `<Kind>:<path>`. */
export type SecretField = SecretResponseDto['uses'][number];

/** Where the value of a secret comes from. */
export type SecretSourceType = SecretResponseDto['source']['type'];

/** The fields that take a secret, with the name the page shows for each. */
const fieldLabels: Record<SecretField, string> = {
  'WebhookEndpoint:auth.config.value': 'Webhook endpoint: API key',
  'AttributeProvider:auth.config.value': 'Attribute provider: API key',
  'IssuanceConfig:authorizationServers.*.upstream.clientSecret':
    'Issuer settings: client secret at an upstream authorization server',
  'Client:secret': 'API client: client secret',
  'KmsConfig:providers.*.vaultToken': 'KMS provider (Vault): token',
  'KmsConfig:providers.*.secretAccessKey': 'KMS provider (AWS KMS): secret access key',
  'KmsConfig:providers.*.pin': 'KMS provider (PKCS#11): PIN',
  'KmsConfig:providers.*.auth.token': 'KMS provider (HTTP): bearer token',
  'KmsConfig:providers.*.auth.clientSecret': 'KMS provider (HTTP): client secret',
  'KmsConfig:providers.*.clientSecret': 'KMS provider (CSC): client secret',
  'KmsConfig:providers.*.sad': 'KMS provider (CSC): signature activation data',
  'KmsConfig:providers.*.authorizeAuthData.*.value': 'KMS provider (CSC): authorization data',
};

/** Every field a secret can be meant for, in the order the form offers them. */
export const SECRET_FIELDS = Object.keys(fieldLabels) as SecretField[];

/** The name the page shows for a field; a field this client does not know shows as it is. */
export function secretFieldLabel(field: string): string {
  return fieldLabels[field as SecretField] ?? field;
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

/** An environment variable name the backend accepts. */
export const ENV_NAME_PATTERN = /^[A-Z0-9_]{1,255}$/;

/** A Vault KV mount the backend accepts: one path segment. */
export const VAULT_SEGMENT_PATTERN = /^[A-Za-z0-9._~+=,:-]+$/;

/** A path below the mount: segments separated by single `/`, none at the start or end. */
export const VAULT_PATH_PATTERN = /^[A-Za-z0-9._~+=,:-]+(?:\/[A-Za-z0-9._~+=,:-]+)*$/;

/** A key inside a Vault secret. */
export const VAULT_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Shown on every secrets page: secrets can be defined, but no field can name one yet, so the
 * fields and origins are stored and checked for form only.
 */
export const NOT_IN_USE_NOTICE =
  'No field reads a secret yet. EUDIPLO stores the fields and origins you choose and checks their form, but nothing uses the secret until a later version lets fields name it.';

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

/** Accepts an empty field or an origin such as `https://crm.example`. */
export const originValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = (control.value as string | null)?.trim();
  if (!value || originOf(value)) return null;
  return { origin: 'Write scheme, host and port only, for example https://crm.example' };
};

/** What a secret is meant for: its fields and the origins its value is meant to be sent to. */
export interface SecretReach {
  uses: readonly string[];
  destinations?: readonly string[] | null;
}

/**
 * Whether `next` is meant for more than `stored`: a field more, an origin more, or no limit on
 * the origins any longer. The backend then refuses to keep the stored value without it being
 * sent again, so the form asks for it. Mirrors `widens` in the backend's `tenant-secret.ts`.
 */
export function widens(stored: SecretReach, next: SecretReach): boolean {
  if (next.uses.some((field) => !stored.uses.includes(field))) return true;
  const before = (stored.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  if (before.length === 0) return false;
  const after = (next.destinations ?? []).map((entry) => originOf(entry) ?? entry);
  if (after.length === 0) return true;
  return after.some((origin) => !before.includes(origin));
}

/**
 * Why the form needs a value: for a new secret, for a secret that had no stored value, or for
 * a stored value now meant for a field or origin it was not meant for. Undefined when an empty field keeps the value.
 */
export type ValueRequirement = 'new' | 'no-stored-value' | 'widened' | undefined;

export function valueRequirement(
  loaded: SecretResponseDto | undefined,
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
