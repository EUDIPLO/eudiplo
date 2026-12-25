import type { SessionRetentionDto } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';
import {
  retentionRefusal,
  settingNames,
  settingsShortenedBy,
  shortenedSettingsOf,
} from './retention-shortened';

const inEffect: SessionRetentionDto = {
  ttlSeconds: 86_400,
  cleanupMode: 'anonymize',
  evidenceRetentionSeconds: 86_400,
  logRetentionSeconds: null,
  keepIssuanceRecords: true,
};

describe('settingsShortenedBy', () => {
  it('lists a period below the one in effect and Full Delete where sessions are anonymized', () => {
    expect(
      settingsShortenedBy(
        {
          ttlSeconds: 3600,
          cleanupMode: 'full',
          evidenceRetentionSeconds: 86_399,
          logRetentionSeconds: 3_153_600_000,
        },
        inEffect
      )
    ).toEqual(['ttlSeconds', 'cleanupMode', 'evidenceRetentionSeconds', 'logRetentionSeconds']);
  });

  it('lists nothing for equal or longer periods, Anonymize, and Full Delete that is in effect', () => {
    expect(
      settingsShortenedBy(
        { ttlSeconds: 86_400, cleanupMode: 'anonymize', evidenceRetentionSeconds: 90_000 },
        inEffect
      )
    ).toEqual([]);
    expect(
      settingsShortenedBy(
        { cleanupMode: 'full', logRetentionSeconds: 7200 },
        { ...inEffect, cleanupMode: 'full', logRetentionSeconds: 3600 }
      )
    ).toEqual([]);
    expect(
      settingsShortenedBy({ logRetentionSeconds: 3599 }, { ...inEffect, logRetentionSeconds: 3600 })
    ).toEqual(['logRetentionSeconds']);
  });

  it('leaves a removed value to the backend, which knows the default that replaces it', () => {
    expect(
      settingsShortenedBy(
        { ttlSeconds: null, evidenceRetentionSeconds: null, logRetentionSeconds: null },
        inEffect
      )
    ).toEqual([]);
    expect(settingsShortenedBy({}, inEffect)).toEqual([]);
  });
});

describe('shortenedSettingsOf', () => {
  it('reads the settings of a RETENTION_SHORTENED answer in the order of the form', () => {
    expect(
      shortenedSettingsOf({
        statusCode: 403,
        errorCode: 'RETENTION_SHORTENED',
        code: 'RETENTION_SHORTENED',
        message: 'Removing data sooner (evidenceRetentionSeconds, ttlSeconds) requires …',
        settings: ['evidenceRetentionSeconds', 'ttlSeconds', 'somethingNew'],
      })
    ).toEqual(['ttlSeconds', 'evidenceRetentionSeconds']);
  });

  it('is empty for the refusal without a code and for other errors', () => {
    expect(
      shortenedSettingsOf({
        statusCode: 403,
        message: 'Changing keepIssuanceRecords requires the tenant:admin role',
      })
    ).toEqual([]);
    expect(shortenedSettingsOf({ code: 'RETENTION_SHORTENED' })).toEqual([]);
    expect(shortenedSettingsOf(new TypeError('Failed to fetch'))).toEqual([]);
  });
});

describe('retentionRefusal', () => {
  it('names the settings as the page does and the role that may shorten them', () => {
    expect(settingNames(['ttlSeconds', 'cleanupMode'])).toBe(
      'the session TTL and the cleanup mode'
    );
    expect(retentionRefusal('save', ['ttlSeconds', 'logRetentionSeconds'])).toBe(
      'Not saved: the change to the session TTL and the session log retention removes data sooner than the settings in effect. Removing data sooner needs the tenant:admin role, because the settings apply to issuance and presentation sessions alike.'
    );
    expect(retentionRefusal('reset', ['cleanupMode'])).toBe(
      'Not reset: the global default of the cleanup mode removes data sooner than the stored settings. Removing data sooner needs the tenant:admin role, because the settings apply to issuance and presentation sessions alike.'
    );
  });
});
