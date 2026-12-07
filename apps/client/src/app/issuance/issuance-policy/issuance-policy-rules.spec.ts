import { describe, expect, it } from 'vitest';
import { describeRules, POLICY_OID_PATTERN } from './issuance-policy-rules';

describe('describeRules', () => {
  it('lists the rules a policy sets, in the order of the form', () => {
    expect(
      describeRules({
        issuanceMode: 'deferred',
        maxCredentialLifetimeSeconds: 86_400,
        acceptedKeyStorageLevels: ['iso_18045_high', 'iso_18045_enhanced-basic'],
        keyAttestationRequired: true,
        statusManagementRequired: false,
        requiredPresentationConfigId: 'pid',
      })
    ).toEqual([
      { label: 'Required presentation', value: 'pid' },
      { label: 'Key attestation', value: 'Required' },
      {
        label: 'Accepted key storage levels',
        // A level the forms do not offer, such as from an imported file, shows as stored.
        value: 'ISO 18045 High, iso_18045_enhanced-basic',
      },
      { label: 'Longest credential lifetime', value: '1 day' },
      { label: 'Status management', value: 'Not required' },
      { label: 'Issuance mode', value: 'Deferred' },
    ]);
  });

  it('lists nothing for a policy without rules', () => {
    expect(describeRules({})).toEqual([]);
    expect(describeRules(undefined)).toEqual([]);
  });
});

describe('POLICY_OID_PATTERN', () => {
  it.each([
    ['1.3.6.1.4.1.99999.1', true],
    ['2.999', true],
    ['3.1', false],
    ['1', false],
    ['1.03', false],
    ['1..2', false],
  ])('%s: %s', (oid, valid) => {
    expect(POLICY_OID_PATTERN.test(oid)).toBe(valid);
  });
});
