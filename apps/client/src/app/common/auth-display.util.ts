import type { FormGroup } from '@angular/forms';

/** The API key of an endpoint: a value (`<redacted>` once stored), or a secret of the tenant. */
export type ApiKeyValue = string | { secretRef: string };

/** Auth of an endpoint as the API returns or takes it, loosely typed. */
export interface LooseAuth {
  type?: string;
  config?: { headerName?: string; value?: ApiKeyValue };
}

export function getApiKeyAuthType(auth?: { type?: string }): string {
  return auth?.type === 'apiKey' ? 'API Key' : 'None';
}

export interface AuthFormValue {
  authType: 'apiKey' | 'none';
  authHeaderName: string;
  authHeaderValue: string;
  /** Whether the API key is a value entered here or a secret of the tenant. */
  authValueSource: 'value' | 'secret';
  /** ID of the secret, with `authValueSource` 'secret'. */
  authSecretRef: string;
}

export function buildAuthConfig(
  auth: AuthFormValue
): { type: 'apiKey'; config: { headerName: string; value: ApiKeyValue } } | { type: 'none' } {
  if (auth.authType !== 'apiKey') return { type: 'none' };
  return {
    type: 'apiKey',
    config: {
      headerName: auth.authHeaderName,
      value:
        auth.authValueSource === 'secret'
          ? { secretRef: auth.authSecretRef.trim() }
          : auth.authHeaderValue,
    },
  };
}

/** The ID of the secret the API key names, or null for a value or no API key. */
export function getApiKeySecretRef(auth?: LooseAuth): string | null {
  const value = auth?.type === 'apiKey' ? auth.config?.value : undefined;
  return value && typeof value === 'object' && typeof value.secretRef === 'string'
    ? value.secretRef
    : null;
}

export function toAuthFormValue(auth?: LooseAuth): AuthFormValue {
  const apiKey = auth?.type === 'apiKey';
  const secretRef = getApiKeySecretRef(auth);
  const value = auth?.config?.value;
  return {
    authType: apiKey ? 'apiKey' : 'none',
    authHeaderName: apiKey ? auth?.config?.headerName || '' : '',
    authHeaderValue: apiKey && typeof value === 'string' ? value : '',
    authValueSource: secretRef === null ? 'value' : 'secret',
    authSecretRef: secretRef ?? '',
  };
}

export function getApiKeyHeaderName(auth?: {
  type?: string;
  config?: { headerName?: string };
}): string | null {
  if (auth?.type === 'apiKey') {
    return auth.config?.headerName || null;
  }

  return null;
}

/** The auth form control for a request path the backend names in a validation issue. */
export function authControlPath(path: string): string {
  const controls: Record<string, string> = {
    auth: 'authType',
    'auth.type': 'authType',
    'auth.config.headerName': 'authHeaderName',
    'auth.config.value': 'authHeaderValue',
    'auth.config.value.secretRef': 'authSecretRef',
  };
  return controls[path] ?? path;
}

/**
 * Clears the backend's issues of the header fields when the auth type or the source of the API
 * key changes, so a field that is hidden now does not keep Save disabled.
 */
export function clearAuthFieldIssuesOnTypeChange(form: FormGroup): void {
  const update = () => {
    for (const name of ['authHeaderName', 'authHeaderValue', 'authSecretRef']) {
      form.get(name)?.updateValueAndValidity();
    }
  };
  form.get('authType')!.valueChanges.subscribe(update);
  form.get('authValueSource')?.valueChanges.subscribe(update);
}
