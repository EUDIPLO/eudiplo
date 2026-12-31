import { describe, expect, it } from 'vitest';
import {
  credentialConfigSchema,
  issuanceConfigSchema,
  presentationConfigSchema,
  type SchemaValidation,
} from '../utils/schemas';
import {
  credentialSettingsNotInForm,
  issuanceSettingsNotInForm,
  presentationSettingsNotInForm,
  type SettingsNotInForm,
} from './settings-not-in-form';

describe('settings not in the form', () => {
  it('names those of a verification config, but not what every export has', () => {
    expect(presentationSettingsNotInForm({ skewSeconds: 5, readerAuth: {} })).toEqual([
      'skewSeconds',
      'readerAuth',
    ]);
    const exported = { id: 'a', skewSeconds: 60, readerAuth: null };
    expect(presentationSettingsNotInForm(exported)).toEqual([]);
  });

  it('names those of a credential config, such as that it is disabled', () => {
    const options = [{ details: ['once_only'] }, { details: ['limited_time'] }];
    expect(
      credentialSettingsNotInForm({
        disabled: true,
        subjectBinding: {},
        config: { credentialReusePolicy: { options } },
      })
    ).toEqual([
      'subjectBinding',
      "disabled (use Disable on the config's page)",
      'more than one option of credentialReusePolicy',
    ]);
    expect(
      credentialSettingsNotInForm({
        disabled: false,
        schemaMeta: null,
        config: { credentialReusePolicy: { options: options.slice(1) } },
      })
    ).toEqual([]);
  });

  it('names those of the issuer settings', () => {
    expect(
      issuanceSettingsNotInForm({ batchSize: 1, offerLifetimeSeconds: 60, authenticSources: null })
    ).toEqual(['offerLifetimeSeconds']);
  });

  // A setting new in a schema fails here: give the form a control for it and list it below, or
  // have JSON View name it.
  it.each<[string, SchemaValidation, SettingsNotInForm, string[]]>([
    [
      'verification config',
      presentationConfigSchema,
      presentationSettingsNotInForm,
      [
        'id',
        'description',
        'lifeTime',
        'statusCheckMode',
        'dcql_query',
        'transaction_data',
        'registration_cert',
        'webhookEndpointId',
        'attached',
        'redirectUri',
        'accessKeyChainId',
        'allowedOrigins',
        'allowUntrustedIssuers',
        'allowOverasking',
        'dropUnrequestedClaims',
      ],
    ],
    [
      'credential config',
      credentialConfigSchema,
      credentialSettingsNotInForm,
      [
        'id',
        'description',
        'config',
        'fields',
        'attributeProviderId',
        'webhookEndpointId',
        'policyId',
        'vct',
        'keyBinding',
        'keyChainId',
        'statusManagement',
        'activeCredentials',
        'revokeWithWalletUnit',
        'iaeActions',
        'sdJwtTrustFormat',
        'lifeTime',
        'timeGranularity',
        'embeddedDisclosurePolicy',
        'claimSources',
        'approval',
        'authorizationServers',
      ],
    ],
    [
      'issuer settings',
      issuanceConfigSchema,
      issuanceSettingsNotInForm,
      [
        'batchSize',
        'dPopRequired',
        'walletAttestationRequired',
        'walletProviderTrustLists',
        'walletAttestationStatusCheckMode',
        'authorizationServers',
        'federation',
        'registrationCertificate',
        'display',
        'notificationEndpointEnabled',
        'credentialResponseEncryption',
        'credentialRequestEncryption',
        'txCodeMaxAttempts',
        'signedMetadata',
      ],
    ],
  ])('covers every setting of the schema of the %s', (_, schema, notInForm, inForm) => {
    const settings = Object.keys(schema.getSchema().properties);
    const named = notInForm(Object.fromEntries(settings.map((name) => [name, true])));

    expect([...inForm, ...named.map((name) => name.split(' ')[0])].sort()).toEqual(settings.sort());
  });
});
