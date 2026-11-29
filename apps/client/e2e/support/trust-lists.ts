import type { Page } from '@playwright/test';
import { expect } from './test';
import { resolvedE2EConfig } from './e2e-config';
import { certificatePem, createKeyChain } from './key-chains';

const api = resolvedE2EConfig.apiBaseUrl;

/** Scheme information for trust lists of specs that are not about it; every list needs one. */
export const TEST_TRUST_LIST_SCHEME = {
  name: 'E2E test scheme',
  operatorAddress: {
    streetAddress: 'Example Street 1',
    country: 'DE',
    contactUri: 'operator@example.com',
    website: 'https://operator.example/',
  },
  informationUri: 'https://operator.example/scheme',
  policyUri: 'https://operator.example/policy',
};

/** Fills the required fields of the Scheme Information section of the trust list form. */
export async function fillTrustListScheme(page: Page): Promise<void> {
  const scheme = page.getByRole('region', { name: 'Scheme Information' });
  const address = TEST_TRUST_LIST_SCHEME.operatorAddress;
  await scheme.getByRole('textbox', { name: 'Scheme Name' }).fill(TEST_TRUST_LIST_SCHEME.name);
  await scheme.getByRole('textbox', { name: 'Street Address' }).fill(address.streetAddress);
  await scheme.getByRole('textbox', { name: 'Country' }).fill(address.country);
  await scheme.getByRole('textbox', { name: 'E-mail Address' }).fill(address.contactUri);
  await scheme.getByRole('textbox', { name: 'Website' }).fill(address.website);
  await scheme
    .getByRole('textbox', { name: 'Scheme Information URI' })
    .fill(TEST_TRUST_LIST_SCHEME.informationUri);
  await scheme.getByRole('textbox', { name: 'Policy URI' }).fill(TEST_TRUST_LIST_SCHEME.policyUri);
}

/**
 * Creates a trust list with one external provider and the key chain that signs it, which a trust
 * list needs: by default a wallet providers list with one wallet provider.
 */
export async function createTrustList(
  token: string,
  id: string,
  description: string,
  profile: 'wallet-providers' | 'eaa-providers' = 'wallet-providers'
): Promise<void> {
  const walletSolution =
    profile === 'wallet-providers'
      ? {
          walletSolution: {
            name: 'Example Wallet',
            uniqueIdentifier: 'urn:example:wallet-solution:1',
          },
        }
      : {};
  await createKeyChain(token, 'trustList', `${description} signing`);
  const response = await fetch(`${api}/api/trust-list`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      description,
      profile,
      scheme: TEST_TRUST_LIST_SCHEME,
      entities: [
        {
          type: 'external',
          issuerCertPem: certificatePem,
          revocationCertPem: certificatePem,
          info: {
            name: 'Example Wallet Provider',
            contactUri: 'info@example.com',
            website: 'https://example.com/',
            country: 'DE',
            ...(profile === 'wallet-providers' ? { memberState: 'DE' } : {}),
            phone: '+49-30-1234567',
            streetAddress: 'Example Street 1',
            uri: 'https://example.com/terms',
          },
          ...walletSolution,
        },
      ],
    }),
  });
  expect(response.status, await response.clone().text()).toBe(201);
}
