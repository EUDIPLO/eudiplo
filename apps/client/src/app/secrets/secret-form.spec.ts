import { FormControl } from '@angular/forms';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';

import {
  originOf,
  originValidator,
  SECRET_FIELDS,
  secretDeleteConfirmation,
  secretFieldLabel,
  sourcePayload,
  type SourceFormValue,
  valueRequirement,
  VAULT_KEY_PATTERN,
  VAULT_PATH_PATTERN,
  VAULT_SEGMENT_PATTERN,
  widens,
} from './secret-form';

const stored = (
  uses: SecretResponseDto['uses'],
  destinations: string[] | null = null
): SecretResponseDto => ({ id: 'crm', source: { type: 'stored' }, uses, destinations });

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

  it.each<[string, SecretResponseDto, Parameters<typeof widens>[1], boolean]>([
    [
      'the same reach',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: ['https://a.example/'] },
      false,
    ],
    ['a field less', stored([webhook, provider]), { uses: [webhook] }, false],
    ['a field more', stored([webhook]), { uses: [webhook, provider] }, true],
    [
      'a first origin limit',
      stored([webhook]),
      { uses: [webhook], destinations: ['https://a.example'] },
      false,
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
      'no origin limit any longer',
      stored([webhook], ['https://a.example']),
      { uses: [webhook], destinations: [] },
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
});
