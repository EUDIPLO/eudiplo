import { FormControl } from '@angular/forms';
import { describe, expect, it } from 'vitest';

import {
  certificateBase64,
  certificateChainValidator,
  certificatePem,
  certificateValidator,
  normalizeCertificates,
  readCertificates,
} from './certificate-validator';
import {
  OTHER_TEST_ROOT_CERTIFICATE_PEM,
  pemToBase64Der,
  TEST_ROOT_CERTIFICATE_PEM,
} from './certificate-validator.testing';

function errors(value: unknown) {
  return certificateValidator(new FormControl(value));
}

const root = pemToBase64Der(TEST_ROOT_CERTIFICATE_PEM);
const other = pemToBase64Der(OTHER_TEST_ROOT_CERTIFICATE_PEM);

function bytes(base64: string): number[] {
  return [...atob(base64)].map((c) => c.charCodeAt(0));
}

function base64(values: number[]): string {
  return btoa(String.fromCharCode(...values));
}

describe('certificateValidator', () => {
  it('accepts one certificate in base64 DER, with or without line breaks', () => {
    expect(errors(root)).toBeNull();
    expect(errors(other)).toBeNull();
    expect(errors(` ${root.replace(/.{64}/g, '$&\n')}\n`)).toBeNull();
  });

  it('accepts one PEM certificate', () => {
    expect(errors(TEST_ROOT_CERTIFICATE_PEM)).toBeNull();
    expect(errors(`\r\n${OTHER_TEST_ROOT_CERTIFICATE_PEM.replaceAll('\n', '\r\n')}`)).toBeNull();
  });

  it('leaves an empty value to Validators.required', () => {
    expect(errors('')).toBeNull();
    expect(errors(null)).toBeNull();
  });

  it('counts the certificates of a PEM chain, padded or not', () => {
    expect(errors(TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM)).toEqual({
      multipleCertificates: { count: 2 },
    });
    expect(errors(`${OTHER_TEST_ROOT_CERTIFICATE_PEM}\n${TEST_ROOT_CERTIFICATE_PEM}`)).toEqual({
      multipleCertificates: { count: 2 },
    });
    expect(
      errors(
        TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM + TEST_ROOT_CERTIFICATE_PEM
      )
    ).toEqual({ multipleCertificates: { count: 3 } });
  });

  it('counts certificates whose DER is written one after the other', () => {
    expect(errors(base64([...bytes(other), ...bytes(root)]))).toEqual({
      multipleCertificates: { count: 2 },
    });
    // Base64 joined without padding in between decodes to the same.
    expect(errors(root + other)).toEqual({ multipleCertificates: { count: 2 } });
  });

  it.each([
    ['whitespace', '   '],
    ['PEM armor without a body', '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----'],
    ['base64url characters', root.replaceAll('+', '-').replaceAll('/', '_')],
    ['a length that is not a multiple of 4', `${root}A`],
    ['base64 that is not DER', btoa('root certificate')],
    ['a truncated certificate', base64(bytes(root).slice(0, 300))],
    ['a certificate followed by one byte', base64([...bytes(root), 0x30])],
    ['a certificate followed by other bytes', base64([...bytes(root), 0x05, 0x00])],
    ['a DER SEQUENCE that is not a certificate', base64([0x30, 0x03, 0x02, 0x01, 0x01])],
    [
      'a certificate with a fourth field',
      base64([0x30, 0x82, 0x01, 0x72, ...bytes(root).slice(4), 0x05, 0x00]),
    ],
    ['an indefinite length', base64([0x30, 0x06, 0x30, 0x80, 0x30, 0x00, 0x03, 0x00])],
    [
      'more than four length bytes',
      base64([0x30, 0x85, 0, 0, 0, 1, 0x70, ...bytes(root).slice(4)]),
    ],
    ['padded base64 followed by more base64', other + root],
    [
      'a PEM block that is not closed',
      `${TEST_ROOT_CERTIFICATE_PEM}-----BEGIN CERTIFICATE-----\n${other}`,
    ],
    [
      'a PEM block of another type',
      TEST_ROOT_CERTIFICATE_PEM.replaceAll('CERTIFICATE', 'PUBLIC KEY'),
    ],
  ])('rejects %s', (_, value) => {
    expect(errors(value)).toEqual({ certificate: true });
  });

  it('stays fast on many PEM markers without an end', () => {
    const started = performance.now();

    expect(errors('-----BEGIN CERTIFICATE-----'.repeat(40_000))).toEqual({ certificate: true });
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('certificateBase64', () => {
  it('reduces one certificate to its base64 DER', () => {
    expect(certificateBase64(TEST_ROOT_CERTIFICATE_PEM)).toBe(root);
    expect(certificateBase64(` ${other.replace(/.{64}/g, '$&\n')} `)).toBe(other);
  });

  it('leaves a value that is not a certificate to the backend', () => {
    expect(certificateBase64('not a certificate')).toBe('not a certificate');
  });
});

describe('readCertificates', () => {
  it('reads every certificate of a PEM chain in its order', () => {
    expect(readCertificates(TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM)).toEqual([
      root,
      other,
    ]);
  });

  it('splits certificates whose DER is written one after the other', () => {
    expect(readCertificates(base64([...bytes(other), ...bytes(root)]))).toEqual([other, root]);
  });

  it('ignores the text OpenSSL writes around PEM blocks, as the backend does', () => {
    // openssl pkcs12 -nokeys
    const pkcs12 = [
      'Bag Attributes',
      '    localKeyID: 01 00 00 00',
      'subject=CN = Test Root',
      'issuer=CN = Test Root',
      TEST_ROOT_CERTIFICATE_PEM,
      'Bag Attributes: <No Attributes>',
      'subject=CN = Test Root 2',
      OTHER_TEST_ROOT_CERTIFICATE_PEM,
    ].join('\n');
    // openssl s_client -showcerts
    const showcerts = ` 0 s:CN = Test Root\n   i:CN = Test Root\n${TEST_ROOT_CERTIFICATE_PEM}---\n`;

    expect(readCertificates(pkcs12)).toEqual([root, other]);
    expect(readCertificates(showcerts)).toEqual([root]);
    expect(errors(showcerts)).toBeNull();
  });

  it('refuses base64 DER next to PEM blocks instead of dropping it', () => {
    expect(
      readCertificates(`${other.replace(/.{64}/g, '$&\n')}\n${TEST_ROOT_CERTIFICATE_PEM}`)
    ).toBe(undefined);
  });

  it('refuses a private key pasted with the certificate', () => {
    const key =
      '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg\n-----END PRIVATE KEY-----';

    expect(readCertificates(`${key}\n${TEST_ROOT_CERTIFICATE_PEM}`)).toBeUndefined();
  });

  it('is undefined for a value that is not certificates', () => {
    expect(readCertificates('')).toBeUndefined();
    expect(readCertificates(btoa('root certificate'))).toBeUndefined();
  });
});

describe('certificatePem', () => {
  it('wraps base64 DER in a PEM block of 64-character lines', () => {
    expect(certificatePem(root)).toBe(TEST_ROOT_CERTIFICATE_PEM.trim());
    expect(certificatePem(other)).toBe(OTHER_TEST_ROOT_CERTIFICATE_PEM.trim());
  });
});

describe('certificateChainValidator', () => {
  function chainErrors(value: unknown) {
    return certificateChainValidator(new FormControl(value));
  }

  it('accepts one certificate or several, as PEM or base64 DER', () => {
    expect(chainErrors(root)).toBeNull();
    expect(chainErrors(TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM)).toBeNull();
    expect(chainErrors(base64([...bytes(other), ...bytes(root)]))).toBeNull();
  });

  it('leaves an empty value to Validators.required', () => {
    expect(chainErrors('')).toBeNull();
    expect(chainErrors(null)).toBeNull();
  });

  it('rejects a value that is not certificates', () => {
    expect(chainErrors('   ')).toEqual({ certificate: true });
    expect(chainErrors(btoa('root certificate'))).toEqual({ certificate: true });
    expect(chainErrors(TEST_ROOT_CERTIFICATE_PEM.replaceAll('CERTIFICATE', 'PRIVATE KEY'))).toEqual(
      { certificate: true }
    );
  });
});

describe('normalizeCertificates', () => {
  const pem = TEST_ROOT_CERTIFICATE_PEM.trim();
  const wrapped = ` ${root.replace(/.{64}/g, '$&\n')}\n`;

  it('gives one certificate as base64 DER whatever form it was entered in', () => {
    for (const value of [root, wrapped, TEST_ROOT_CERTIFICATE_PEM]) {
      expect(normalizeCertificates(value, 'single', 'base64Der')).toBe(root);
    }
  });

  it('gives one certificate as PEM whatever form it was entered in', () => {
    for (const value of [root, wrapped, TEST_ROOT_CERTIFICATE_PEM]) {
      expect(normalizeCertificates(value, 'single', 'pem')).toBe(pem);
    }
  });

  it('gives a chain as PEM blocks, also from base64 DER', () => {
    const chain = `${pem}\n${OTHER_TEST_ROOT_CERTIFICATE_PEM.trim()}`;

    expect(normalizeCertificates(base64([...bytes(root), ...bytes(other)]), 'chain', 'pem')).toBe(
      chain
    );
    expect(
      normalizeCertificates(
        `${TEST_ROOT_CERTIFICATE_PEM}\n\n${OTHER_TEST_ROOT_CERTIFICATE_PEM}`,
        'chain',
        'base64Der'
      )
    ).toBe(chain);
  });

  it('is undefined for several certificates in a single field', () => {
    expect(
      normalizeCertificates(
        TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM,
        'single',
        'pem'
      )
    ).toBeUndefined();
  });

  it('is undefined for a value that is not certificates', () => {
    expect(normalizeCertificates('not a certificate', 'chain', 'pem')).toBeUndefined();
    expect(normalizeCertificates('', 'single', 'base64Der')).toBeUndefined();
  });
});
