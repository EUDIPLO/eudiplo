import { FormControl } from '@angular/forms';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';

import {
  CANNOT_NAME_YET,
  canNameSecret,
  narrows,
  originOf,
  type Secret,
  secretUseRefusal,
  originValidator,
  clientSecretAloneValidator,
  SECRET_FIELDS,
  secretDeleteConfirmation,
  secretFieldGroups,
  secretFieldLabel,
  type SecretUse,
  secretUsePage,
  sourcePayload,
  type SourceFormValue,
  valueRequirement,
  VAULT_KEY_PATTERN,
  VAULT_PATH_PATTERN,
  VAULT_SEGMENT_PATTERN,
  widens,
} from './secret-form';

const stored = (uses: SecretResponseDto['uses'], destinations: string[] | null = null): Secret => ({
  id: 'crm',
  source: { type: 'stored' },
  uses,
  destinations,
  allowAnyDestination: false,
});

const webhook = 'WebhookEndpoint:auth.config.value' as const;
const provider = 'AttributeProvider:auth.config.value' as const;

describe('secret form helpers', () => {
  it('names every field the backend lists', () => {
    expect(SECRET_FIELDS).toHaveLength(12);
    for (const field of SECRET_FIELDS) expect(secretFieldLabel(field)).not.toBe(field);
    expect(secretFieldLabel('Unknown:field')).toBe('Unknown:field');
  });

  it.each([
    ['https://crm.example', 'https://crm.example'],
    ['https://crm.example/', 'https://crm.example'],
    ['http://localhost:8080', 'http://localhost:8080'],
    ['https://crm.example/api', undefined],
    ['https://CRM.example', 'https://crm.example'],
    ['https://crm.example:443', 'https://crm.example'],
    ['http://crm.example:80/', 'http://crm.example'],
    ['https://crm.example:8443', 'https://crm.example:8443'],
    ['https://crm.example?x=1', undefined],
    ['https://crm.example?', undefined],
    ['https://crm.example#x', undefined],
    ['https://crm.example/#', undefined],
    ['https://user:pw@crm.example', undefined],
    ['https://user@crm.example', undefined],
    ['ftp://crm.example', undefined],
    ['crm.example', undefined],
  ])('reads %s as origin %s', (text, origin) => {
    expect(originOf(text)).toBe(origin);
  });

  it.each<[RegExp, string, boolean]>([
    [VAULT_SEGMENT_PATTERN, 'kv', true],
    [VAULT_SEGMENT_PATTERN, 'secret.v2~a+b=c,d:e-f', true],
    [VAULT_SEGMENT_PATTERN, 'kv/v2', false],
    [VAULT_SEGMENT_PATTERN, 'k v', false],
    [VAULT_PATH_PATTERN, 'eudiplo/acme/crm', true],
    [VAULT_PATH_PATTERN, 'crm', true],
    [VAULT_PATH_PATTERN, '/eudiplo/crm', false],
    [VAULT_PATH_PATTERN, 'eudiplo/crm/', false],
    [VAULT_PATH_PATTERN, 'eudiplo//crm', false],
    [VAULT_PATH_PATTERN, 'eudiplo/../crm?', false],
    [VAULT_KEY_PATTERN, 'api_key.v-1', true],
    [VAULT_KEY_PATTERN, 'api/key', false],
    [VAULT_KEY_PATTERN, 'api:key', false],
  ])('checks Vault part %s against %s: %s', (pattern, text, valid) => {
    expect(pattern.test(text)).toBe(valid);
  });

  it('accepts an empty origin field and explains a wrong one', () => {
    expect(originValidator(new FormControl(''))).toBeNull();
    expect(originValidator(new FormControl('https://crm.example/api'))).toEqual({
      origin: 'Write scheme, host and port only, for example https://crm.example',
    });
  });

  it.each<[string, Secret, Parameters<typeof widens>[1], boolean]>([
    [
      'the same reach',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: ['https://a.example/'] },
      false,
    ],
    ['a field less', stored([webhook, provider]), { uses: [webhook] }, false],
    ['a field more', stored([webhook]), { uses: [webhook, provider] }, true],
    [
      'a first origin where none was listed',
      stored([webhook]),
      { uses: [webhook], destinations: ['https://a.example'] },
      true,
    ],
    [
      'an origin less',
      stored([webhook], ['https://a.example', 'https://b.example']),
      { uses: [webhook], destinations: ['https://a.example'] },
      false,
    ],
    [
      'an origin more',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: ['https://a.example', 'https://b.example'] },
      true,
    ],
    [
      'removing every origin',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: [] },
      false,
    ],
    [
      'any address after a list',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], allowAnyDestination: true },
      true,
    ],
    [
      'origins after any address',
      { ...stored([webhook]), allowAnyDestination: true },
      { uses: [webhook], destinations: ['https://b.example'] },
      false,
    ],
    [
      'any address after any address',
      { ...stored([webhook]), allowAnyDestination: true },
      { uses: [webhook], allowAnyDestination: true },
      false,
    ],
    [
      'a field more after any address',
      { ...stored([webhook]), allowAnyDestination: true },
      { uses: [webhook, provider], allowAnyDestination: true },
      true,
    ],
  ])('says whether %s widens the reach: %s', (_, loaded, next, expected) => {
    expect(widens(loaded, next)).toBe(expected);
  });

  it('requires a value for a new secret, a first stored value and a wider reach', () => {
    const loaded = stored([webhook]);
    expect(valueRequirement(undefined, { type: 'stored', uses: [webhook] })).toBe('new');
    expect(valueRequirement(undefined, { type: 'env', uses: [webhook] })).toBeUndefined();
    expect(valueRequirement(loaded, { type: 'stored', uses: [webhook] })).toBeUndefined();
    expect(valueRequirement(loaded, { type: 'stored', uses: [webhook, provider] })).toBe('widened');
    expect(
      valueRequirement(
        { ...loaded, source: { type: 'env', name: 'CRM_KEY' } },
        { type: 'stored', uses: [webhook] }
      )
    ).toBe('no-stored-value');
    expect(valueRequirement(loaded, { type: 'vault', uses: [webhook, provider] })).toBeUndefined();
  });

  it('sends only the fields of the chosen source and leaves out an empty value', () => {
    const form: SourceFormValue = {
      type: 'stored',
      value: '',
      name: ' CRM_KEY ',
      mount: ' kv ',
      path: ' eudiplo/crm ',
      key: ' api_key ',
      version: null,
    };
    expect(sourcePayload(form)).toEqual({ type: 'stored' });
    expect(sourcePayload({ ...form, value: 's3cret' })).toEqual({
      type: 'stored',
      value: 's3cret',
    });
    expect(sourcePayload({ ...form, type: 'env' })).toEqual({ type: 'env', name: 'CRM_KEY' });
    expect(sourcePayload({ ...form, type: 'vault' })).toEqual({
      type: 'vault',
      mount: 'kv',
      path: 'eudiplo/crm',
      key: 'api_key',
    });
    expect(sourcePayload({ ...form, type: 'vault', version: 3 })).toMatchObject({ version: 3 });
  });

  it('says what a delete removes', () => {
    expect(secretDeleteConfirmation({ id: 'crm', source: { type: 'stored' } })).toBe(
      'Delete secret "crm"? Its stored value is deleted with it. This cannot be undone.'
    );
    expect(secretDeleteConfirmation({ id: 'crm', source: { type: 'env', name: 'CRM' } })).toBe(
      'Delete secret "crm"? The value at its source stays where it is. This cannot be undone.'
    );
  });
  it('says why a field may not name a secret for a URL, as the backend does', () => {
    const listed = stored([webhook], ['https://crm.example']);
    expect(secretUseRefusal(listed, webhook, 'https://crm.example/hook')).toBeUndefined();
    expect(secretUseRefusal(listed, webhook, '')).toBeUndefined();
    expect(secretUseRefusal(listed, webhook, 'https://other.example/hook')).toBe(
      'Secret "crm" may be sent only to https://crm.example, not to https://other.example.'
    );
    expect(secretUseRefusal(listed, provider, 'https://crm.example/hook')).toBe(
      'Secret "crm" may not be used by this field: its uses do not list it. Edit the secret first.'
    );
    expect(secretUseRefusal(stored([webhook]), webhook, 'https://crm.example')).toBe(
      'Secret "crm" lists no origins and does not allow any address, so it is sent nowhere. Edit the secret first.'
    );
    expect(
      secretUseRefusal(
        { ...stored([webhook]), allowAnyDestination: true },
        webhook,
        'https://any.example/hook'
      )
    ).toBeUndefined();
  });
  it('refuses a secret bound to origins for a field without one, such as a client secret', () => {
    const client = 'Client:secret' as const;
    const bound = stored([client], ['https://crm.example']);
    expect(secretUseRefusal(bound, client, '')).toBe(
      'Secret "crm" must allow any address: API client: client secret is sent to no address with an origin. Edit the secret first.'
    );
    expect(secretUseRefusal({ ...bound, allowAnyDestination: true }, client, '')).toBeUndefined();
    expect(secretUseRefusal(stored([webhook]), client, '')).toBe(
      'Secret "crm" may not be used by this field: its uses do not list it. Edit the secret first.'
    );
  });

  it('checks the status list publication key against the origin of its endpoint', () => {
    const field = 'Tenant:statusListPublication.secretAccessKey' as const;
    const bound = stored([field], ['https://s3.example']);
    expect(secretUseRefusal(bound, field, 'https://s3.example')).toBeUndefined();
    expect(secretUseRefusal(bound, field, 'https://other.example')).toBe(
      'Secret "crm" may be sent only to https://s3.example, not to https://other.example.'
    );
  });

  it('lets the client secret and the status list publication key name a secret', () => {
    expect(canNameSecret('Client:secret')).toBe(true);
    expect(canNameSecret('Tenant:statusListPublication.secretAccessKey')).toBe(true);
    expect(secretFieldLabel('Tenant:statusListPublication.secretAccessKey')).toBe(
      'Status list publication: secret access key'
    );
  });

  it('leaves out a group without fields', () => {
    expect(secretFieldGroups().map((group) => group.label)).toEqual(['Can name a secret']);
    expect(secretFieldGroups()[0].fields).toEqual(SECRET_FIELDS);
    // A field this client does not know cannot name a secret, as far as it can tell.
    const groups = secretFieldGroups([webhook, 'Future:field' as never]);
    expect(groups).toEqual([
      { label: 'Can name a secret', fields: [webhook] },
      { label: CANNOT_NAME_YET, fields: ['Future:field'] },
    ]);
  });

  it.each<[SecretUse, ReturnType<typeof secretUsePage>]>([
    [
      { kind: 'Client', id: 'billing', description: "client 'billing'" },
      { link: ['/clients', 'billing'], roles: ['clients:manage'] },
    ],
    [
      { kind: 'Tenant', id: 'acme', description: 'the status list publication target' },
      { link: ['/status-list-config'], roles: ['issuance:read'] },
    ],
  ])('links %o to its page', (use, page) => {
    expect(secretUsePage(use)).toEqual(page);
  });

  it.each<[string, Secret, Parameters<typeof narrows>[1], boolean]>([
    [
      'the same reach',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: ['https://a.example/'] },
      false,
    ],
    ['a field less', stored([webhook, provider]), { uses: [webhook] }, true],
    ['a field more', stored([webhook]), { uses: [webhook, provider] }, false],
    [
      'an origin less',
      stored([webhook], ['https://a.example', 'https://b.example']),
      { uses: [webhook], destinations: ['https://a.example'] },
      true,
    ],
    [
      'an origin more',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: ['https://a.example', 'https://b.example'] },
      false,
    ],
    [
      'any address after origins',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], allowAnyDestination: true },
      false,
    ],
    [
      'origins after any address',
      { ...stored([webhook]), allowAnyDestination: true },
      { uses: [webhook], destinations: ['https://a.example'] },
      true,
    ],
    [
      'any address kept',
      { ...stored([webhook]), allowAnyDestination: true },
      { uses: [webhook], allowAnyDestination: true },
      false,
    ],
  ])('says whether %s takes something away: %s', (_, loaded, next, expected) => {
    expect(narrows(loaded, next)).toBe(expected);
  });
});

describe('clientSecretAloneValidator', () => {
  it('refuses a client secret together with another field, as the backend does', () => {
    const errors = (uses: string[]) => clientSecretAloneValidator(new FormControl(uses));
    expect(errors(['Client:secret'])).toBeNull();
    expect(
      errors(['WebhookEndpoint:auth.config.value', 'AttributeProvider:auth.config.value'])
    ).toBeNull();
    expect(errors(['Client:secret', 'WebhookEndpoint:auth.config.value'])).toEqual({
      clientSecretAlone: expect.stringContaining('no other field'),
    });
  });
});
