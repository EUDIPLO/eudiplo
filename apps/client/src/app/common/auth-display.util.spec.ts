import { describe, expect, it } from 'vitest';

import {
  authControlPath,
  buildAuthConfig,
  getApiKeySecretRef,
  toAuthFormValue,
} from './auth-display.util';

describe('authControlPath', () => {
  it.each([
    ['auth', 'authType'],
    ['auth.type', 'authType'],
    ['auth.config.headerName', 'authHeaderName'],
    ['auth.config.value', 'authHeaderValue'],
    ['auth.config.value.secretRef', 'authSecretRef'],
    ['url', 'url'],
  ])('puts an issue at %s under %s', (path, control) => {
    expect(authControlPath(path)).toBe(control);
  });
});

describe('API key as a value or a secret', () => {
  const form = {
    authType: 'apiKey' as const,
    authHeaderName: 'X-Key',
    authHeaderValue: 'k3y',
    authValueSource: 'value' as const,
    authSecretRef: ' crm-key ',
  };

  it('sends the value, or the secret by its ID', () => {
    expect(buildAuthConfig(form)).toEqual({
      type: 'apiKey',
      config: { headerName: 'X-Key', value: 'k3y' },
    });
    expect(buildAuthConfig({ ...form, authValueSource: 'secret' })).toEqual({
      type: 'apiKey',
      config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } },
    });
    expect(buildAuthConfig({ ...form, authType: 'none' })).toEqual({ type: 'none' });
  });

  it('reads a stored value and a named secret back into the form', () => {
    expect(
      toAuthFormValue({ type: 'apiKey', config: { headerName: 'X-Key', value: '<redacted>' } })
    ).toEqual({
      authType: 'apiKey',
      authHeaderName: 'X-Key',
      authHeaderValue: '<redacted>',
      authValueSource: 'value',
      authSecretRef: '',
    });
    const named = { type: 'apiKey', config: { headerName: 'X-Key', value: { secretRef: 'crm' } } };
    expect(toAuthFormValue(named)).toEqual({
      authType: 'apiKey',
      authHeaderName: 'X-Key',
      authHeaderValue: '',
      authValueSource: 'secret',
      authSecretRef: 'crm',
    });
    expect(getApiKeySecretRef(named)).toBe('crm');
    expect(getApiKeySecretRef({ type: 'none' })).toBeNull();
  });
});
