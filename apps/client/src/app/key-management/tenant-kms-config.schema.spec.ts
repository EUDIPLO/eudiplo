import Ajv from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import {
  hostBoundProviderIds,
  hostBoundRefusal,
  tenantKmsConfigKeepingSchemaObj,
  tenantKmsConfigSchemaObj,
} from './tenant-kms-config.schema';

describe('tenantKmsConfigSchemaObj', () => {
  const ajv = new Ajv({ allowUnionTypes: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile(tenantKmsConfigSchemaObj);
  const accepts = (provider: Record<string, unknown>) => validate({ providers: [provider] });

  it('has an id of its own, so the editor tells it from the global schema', () => {
    expect(tenantKmsConfigSchemaObj['$id']).toMatch(/\/TenantKmsConfig\.schema\.json$/);
  });

  it('refuses what only the global kms.json may hold', () => {
    expect(
      accepts({ id: 'hsm', type: 'pkcs11', library: '/usr/lib/hsm.so', slot: '0', pin: '1234' })
    ).toBe(false);
    expect(
      accepts({
        id: 'signer',
        type: 'http',
        baseUrl: 'https://signer.example',
        auth: { type: 'mtls', certFile: '/c.pem', keyFile: '/k.pem' },
      })
    ).toBe(false);
    expect(accepts({ id: 'aws', type: 'aws-kms', region: 'eu-central-1' })).toBe(false);
    expect(
      accepts({ id: 'aws', type: 'aws-kms', region: 'eu-central-1', accessKeyId: 'AKIA' })
    ).toBe(false);
    expect(accepts({ id: 'kms', type: 'db', tenants: ['other'] })).toBe(false);
  });

  it('accepts providers that act with their own credentials', () => {
    expect(
      accepts({
        id: 'aws',
        type: 'aws-kms',
        region: 'eu-central-1',
        accessKeyId: 'AKIA',
        secretAccessKey: 'secret',
      })
    ).toBe(true);
    expect(
      accepts({
        id: 'signer',
        type: 'http',
        baseUrl: 'https://signer.example',
        auth: { type: 'bearer', token: 'token' },
      })
    ).toBe(true);
    expect(accepts({ id: 'kms', type: 'db' })).toBe(true);
  });
});

describe('host-bound providers', () => {
  const hsm = { id: 'hsm', type: 'pkcs11', library: '/lib.so', slot: '0', pin: '<redacted>' };
  const mtls = {
    id: 'signer',
    type: 'http',
    baseUrl: 'https://signer.example',
    auth: { type: 'mtls', certFile: '/c.pem', keyFile: '/k.pem' },
  };
  const oneKey = { id: 'aws', type: 'aws-kms', region: 'eu-central-1', accessKeyId: 'AKIA' };
  const bearer = {
    id: 'remote',
    type: 'http',
    baseUrl: 'https://kms.example',
    auth: { type: 'bearer', token: 't' },
  };

  it('lists the providers the backend blocks', () => {
    expect(hostBoundProviderIds({ providers: [hsm, mtls, oneKey, bearer] })).toEqual([
      'hsm',
      'signer',
      'aws',
    ]);
  });

  it('names a new or changed one in one reason, and keeps a stored one unchanged', () => {
    const stored = { providers: [hsm] };
    expect(hostBoundRefusal({ providers: [hsm, bearer] }, stored)).toBeUndefined();
    expect(hostBoundRefusal({ providers: [{ ...hsm, slot: '1' }] }, stored)).toMatch(
      /^providers\[0\] \('hsm'\) is a pkcs11 provider: .*global kms\.json/
    );
    expect(hostBoundRefusal({ providers: [hsm, mtls] }, stored)).toMatch(
      /^providers\[1\] \('signer'\) uses mTLS authentication/
    );
  });

  it('accepts a stored one in the editor schema that keeps it, without tenants', () => {
    const ajv = new Ajv({ allowUnionTypes: true, strict: false });
    addFormats(ajv);
    const validate = ajv.compile(tenantKmsConfigKeepingSchemaObj);
    expect(validate({ providers: [hsm] })).toBe(true);
    expect(validate({ providers: [{ id: 'kms', type: 'db', tenants: ['x'] }] })).toBe(false);
  });
});
