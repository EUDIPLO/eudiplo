import { describe, expect, it } from 'vitest';
import type { KmsConfigDto } from '@eudiplo/sdk-core';
import { kmsSecretRefs } from './kms-named-secrets';

describe('kmsSecretRefs', () => {
  const config = {
    providers: [
      {
        id: 'csc',
        type: 'csc',
        baseUrl: 'https://csc.example',
        tokenUrl: 'https://csc.example/token',
        clientId: 'eudiplo',
        clientSecret: '<redacted>',
        sad: { secretRef: 'sad' },
        authorizeAuthData: [{ id: 'PIN', value: { secretRef: 'pin' } }],
      },
      { id: 'db', type: 'db' },
    ],
  } as unknown as KmsConfigDto;

  it('lists the credentials of a provider that name a secret, with their path', () => {
    expect(kmsSecretRefs(config, 'csc')).toEqual([
      { path: 'sad', field: 'KmsConfig:providers.*.sad', id: 'sad' },
      {
        path: 'authorizeAuthData[0].value',
        field: 'KmsConfig:providers.*.authorizeAuthData.*.value',
        id: 'pin',
      },
    ]);
  });

  it('lists none for another provider or without a configuration', () => {
    expect(kmsSecretRefs(config, 'db')).toEqual([]);
    expect(kmsSecretRefs(config, 'global')).toEqual([]);
    expect(kmsSecretRefs(undefined, 'csc')).toEqual([]);
  });
});
