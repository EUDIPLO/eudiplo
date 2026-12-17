import { expect, test } from './support/test';
import { tenantToken } from './support/clients';
import { hasAuthCredentials, resolvedE2EConfig } from './support/e2e-config';
import { certificatePem } from './support/key-chains';

// An external trust list in the Simple DCQL editor: its signer certificate is entered as PEM,
// refused while it is not a certificate, and stored as Base64 DER.

const externalUrl = 'https://trust.example.org/lists/members';
const certificateDer = certificatePem.replaceAll(/-----[^-]+-----|\s/g, '');

test('an external trust list takes its signer certificate as PEM and stores Base64 DER', async ({
  page,
  request,
}) => {
  test.skip(
    !hasAuthCredentials,
    'Set E2E_TENANT_CLIENT_ID and E2E_TENANT_CLIENT_SECRET for tenant flow tests.'
  );
  // Build mode imports the demo tenant with the config "pid", which the test copies.
  test.skip(!resolvedE2EConfig.useBuild, 'Needs the demo tenant of build mode.');

  await page.goto('/presentation-config/pid/copy');
  const configId = `external-trust-${Date.now()}`;
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill(configId);
  await page.getByRole('tab', { name: '2. Credentials' }).click();

  await page.getByRole('button', { name: 'Add external trust list' }).click();
  await page.getByRole('textbox', { name: 'External trust-list URL' }).fill(externalUrl);
  await page.getByText('Trust-list verification material').click();
  const certificate = page.getByRole('textbox', { name: 'Trust list signer certificate' });

  // Text that is not a certificate is refused at the field and keeps the config from saving.
  await certificate.fill('not a certificate');
  await certificate.blur();
  await expect(
    page.getByText('Enter one X.509 certificate as PEM or Base64 DER, or load a certificate file.')
  ).toBeVisible();
  await page.getByRole('button', { name: 'Create Verification Config' }).click();
  await expect(
    page
      .getByRole('region', { name: 'Issuer trust' })
      .getByText('Fix the trust list signer certificate of the external trust list.')
  ).toBeVisible();
  await expect(page).toHaveURL(/\/presentation-config\/pid\/copy$/);

  // A PEM certificate as copied from a key chain page, header lines included.
  await certificate.fill(certificatePem);
  await page.getByRole('button', { name: 'Create Verification Config' }).click();
  await expect(page).toHaveURL(new RegExp(`/presentation-config/${configId}$`));

  const response = await request.get(
    `${resolvedE2EConfig.apiBaseUrl}/api/verifier/config/${configId}`,
    { headers: { Authorization: `Bearer ${await tenantToken(request)}` } }
  );
  expect(response.ok(), await response.text()).toBe(true);
  const { dcql_query } = (await response.json()) as {
    dcql_query: { credentials: { trusted_authorities?: { values: unknown[] }[] }[] };
  };
  const references = dcql_query.credentials.flatMap((credential) =>
    (credential.trusted_authorities ?? []).flatMap((authority) => authority.values)
  );
  expect(references).toContainEqual({ url: externalUrl, verifierX509Der: certificateDer });
});
