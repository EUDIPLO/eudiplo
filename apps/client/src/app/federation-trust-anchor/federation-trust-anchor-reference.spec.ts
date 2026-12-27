import type { IssuanceConfig, PresentationConfig } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';
import {
  issuanceConfigNamesTrustAnchor,
  presentationConfigNamesTrustAnchor,
  presentationConfigTrustAnchorIds,
} from './federation-trust-anchor-reference';

describe('trust anchor references', () => {
  it('finds a trust anchor of the issuance configuration by exact entity ID', () => {
    const config = {
      federation: {
        trustAnchors: [{ entityId: 'https://ta.example', entityConfigurationUri: 'x' }],
      },
    } as unknown as IssuanceConfig;

    expect(issuanceConfigNamesTrustAnchor(config, 'https://ta.example')).toBe(true);
    expect(issuanceConfigNamesTrustAnchor(config, 'https://ta.example/')).toBe(false);
    expect(issuanceConfigNamesTrustAnchor(null, 'https://ta.example')).toBe(false);
  });

  it('collects the openid_federation values of the queries in which federation decides trust', () => {
    const config = {
      dcql_query: {
        credentials: [
          {
            // A trust list decides here, so the backend does not count the trust anchor.
            trusted_authorities: [
              { type: 'openid_federation', values: ['https://beside-a-list.example'] },
              { type: 'etsi_tl', values: [{ trustListId: 'list' }] },
            ],
          },
          {
            trusted_authorities: [{ type: 'openid_federation', values: ['https://ta.example', 7] }],
          },
          {
            trusted_authorities: [{ type: 'openid_federation', values: ['https://other.example'] }],
          },
          {},
        ],
      },
    } as unknown as PresentationConfig;

    expect(presentationConfigTrustAnchorIds(config)).toEqual([
      'https://ta.example',
      'https://other.example',
    ]);
    expect(presentationConfigNamesTrustAnchor(config, 'https://other.example')).toBe(true);
    expect(presentationConfigNamesTrustAnchor(config, 'https://beside-a-list.example')).toBe(false);
    expect(presentationConfigTrustAnchorIds({} as PresentationConfig)).toEqual([]);
  });
});
