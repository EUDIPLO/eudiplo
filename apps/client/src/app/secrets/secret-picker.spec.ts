import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole, grantRoles } from '../common/role-lock.testing';
import type { SecretField } from './secret-form';
import { SecretPicker } from './secret-picker';
import { SecretService } from './secret.service';

const webhook: SecretField = 'WebhookEndpoint:auth.config.value';

const crm: SecretResponseDto = {
  id: 'crm-key',
  description: 'API key of the CRM',
  source: { type: 'stored' },
  uses: [webhook],
  destinations: ['https://crm.example'],
  allowAnyDestination: false,
};
const providerOnly: SecretResponseDto = {
  ...crm,
  id: 'registry-key',
  uses: ['AttributeProvider:auth.config.value'],
};
const anywhere: SecretResponseDto = {
  ...crm,
  id: 'any-key',
  destinations: null,
  allowAnyDestination: true,
};
const nowhere: SecretResponseDto = { ...crm, id: 'nowhere-key', destinations: null };

function picker(getAll: () => Promise<SecretResponseDto[]>, loaded = vi.fn()) {
  TestBed.configureTestingModule({
    providers: [{ provide: SecretService, useValue: { getAll: vi.fn(getAll) } }],
  });
  const created = TestBed.runInInjectionContext(() => new SecretPicker(() => webhook, loaded));
  return { picker: created, loaded, service: TestBed.inject(SecretService) };
}

describe('SecretPicker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('loads the secrets for a caller with secrets:manage and offers those the field may use', async () => {
    grantEveryRole();
    const { picker: secrets, loaded } = picker(async () => [crm, providerOnly, anywhere]);
    expect(secrets.canList).toBe(true);
    expect(secrets.fieldName).toBe(webhook);
    expect(secrets.fieldLabel).toBe('Webhook endpoint: API key');

    secrets.init();
    expect(secrets.loading).toBe(true);
    await vi.waitFor(() => expect(secrets.loading).toBe(false));

    expect(loaded).toHaveBeenCalledOnce();
    expect(secrets.options.map((secret) => secret.id)).toEqual(['crm-key', 'any-key']);
    // A secret the field may not use is still found by its ID, to say why it is refused.
    expect(secrets.chosen(' registry-key ')?.id).toBe('registry-key');
  });

  it('loads nothing without secrets:manage, and the form takes the ID as text', () => {
    grantRoles(['issuance:manage']);
    const { picker: secrets, service } = picker(async () => [crm]);
    expect(secrets.canList).toBe(false);

    secrets.init();
    secrets.creating = true;
    secrets.returned();

    expect(service.getAll).not.toHaveBeenCalled();
    expect(secrets.secrets).toBeUndefined();
    expect(secrets.options).toEqual([]);
    // Without the list, only the form of the ID can be checked.
    expect(secrets.errors('crm-key', 'https://crm.example/hook')).toBeNull();
  });

  it('says why the secrets could not be loaded and loads them again', async () => {
    grantEveryRole();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getAll = vi
      .fn<() => Promise<SecretResponseDto[]>>()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Database unavailable' })
      .mockResolvedValueOnce([crm]);
    const { picker: secrets, loaded } = picker(getAll);

    secrets.init();
    await vi.waitFor(() => expect(secrets.loading).toBe(false));
    expect(secrets.error).toContain('Database unavailable');
    expect(secrets.secrets).toBeUndefined();
    expect(loaded).not.toHaveBeenCalled();

    secrets.load();
    expect(secrets.error).toBe('');
    await vi.waitFor(() => expect(secrets.secrets).toEqual([crm]));
    expect(loaded).toHaveBeenCalledOnce();
  });

  it('loads the list again only when the user returns from creating a secret', async () => {
    grantEveryRole();
    const { picker: secrets, service } = picker(async () => [crm]);
    secrets.init();
    await vi.waitFor(() => expect(secrets.loading).toBe(false));

    secrets.returned();
    expect(service.getAll).toHaveBeenCalledTimes(1);

    secrets.creating = true;
    secrets.returned();
    expect(secrets.creating).toBe(false);
    expect(service.getAll).toHaveBeenCalledTimes(2);
  });

  it('keeps an ID the select has no option for, and says why', async () => {
    grantEveryRole();
    const { picker: secrets } = picker(async () => [crm, providerOnly]);
    // Before the list has loaded, nothing is known about the ID.
    expect(secrets.unlisted('gone')).toBeUndefined();
    secrets.init();
    await vi.waitFor(() => expect(secrets.loading).toBe(false));

    expect(secrets.unlisted('')).toBeUndefined();
    expect(secrets.unlisted('crm-key')).toBeUndefined();
    expect(secrets.unlisted('registry-key')).toEqual({
      id: 'registry-key',
      reason: 'may not be used by this field',
    });
    expect(secrets.unlisted(' gone ')).toEqual({ id: 'gone', reason: 'not found' });
  });

  it('refuses what the backend would refuse, as far as the list tells', async () => {
    grantEveryRole();
    const { picker: secrets } = picker(async () => [crm, providerOnly, anywhere, nowhere]);
    secrets.init();
    await vi.waitFor(() => expect(secrets.loading).toBe(false));
    const url = 'https://crm.example/hook';

    expect(secrets.errors('  ', url)).toEqual({ required: true });
    expect(secrets.errors('Not An ID', url)).toEqual({ pattern: true });
    expect(secrets.errors('gone', url)).toEqual({
      refused: 'Secret "gone" does not exist in this tenant',
    });
    expect(secrets.errors('registry-key', url)?.['refused']).toContain('its uses do not list it');
    expect(secrets.errors('nowhere-key', url)?.['refused']).toContain('it is sent nowhere');
    expect(secrets.errors('crm-key', 'https://other.example/hook')).toEqual({
      refused:
        'Secret "crm-key" may be sent only to https://crm.example, not to https://other.example.',
    });
    expect(secrets.errors('crm-key', url)).toBeNull();
    expect(secrets.errors('any-key', 'https://other.example/hook')).toBeNull();
    // Without a URL yet, the URL field says what is missing.
    expect(secrets.errors('crm-key', '')).toBeNull();
  });

  it('words the message under the field for each error', () => {
    const control = new FormControl('');
    control.setErrors({ required: true });
    expect(SecretPicker.errorMessage(control)).toBe('Choose the secret');
    control.setErrors({ pattern: true });
    expect(SecretPicker.errorMessage(control)).toBe(
      'Use lowercase letters, digits, _ and -, starting with a letter or digit'
    );
    control.setErrors({ refused: 'Secret "gone" does not exist in this tenant' });
    expect(SecretPicker.errorMessage(control)).toBe('Secret "gone" does not exist in this tenant');
    control.setErrors(null);
    expect(SecretPicker.errorMessage(control)).toBe('');
  });
});
