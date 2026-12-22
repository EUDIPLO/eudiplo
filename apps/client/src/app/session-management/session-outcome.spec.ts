import type { Session } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';

import {
  isFinishedSession,
  sessionResult,
  sessionStatusClass,
  sessionStatusLabel,
} from './session-outcome';

type ResultInput = Parameters<typeof sessionResult>[0];
const session = (fields: Partial<Session>) => fields as ResultInput;

describe('sessionResult', () => {
  it('is null while the session is pending', () => {
    expect(sessionResult(session({ status: 'active' }))).toBeNull();
    expect(sessionResult(session({ status: 'fetched' }))).toBeNull();
  });

  describe('with a refused credential request', () => {
    const lastIssuanceError = {
      credentialConfigurationId: 'membership',
      error: 'invalid_credential_request',
      message: 'the webhook answered with HTTP 500',
      occurredAt: '2026-12-22T18:01:12.000Z',
    };

    const refusedRequest = {
      message: 'membership: the webhook answered with HTTP 500',
      code: 'invalid_credential_request',
      occurredAt: '2026-12-22T18:01:12.000Z',
    };

    it.each(['active', 'fetched'] as const)('shows it while the session is %s', (status) => {
      expect(sessionResult(session({ status, consumed: true, lastIssuanceError }))).toMatchObject({
        tone: 'error',
        title: 'The last credential request was refused',
        message: null,
        refusedRequest,
        hint: expect.stringContaining('stays open'),
        code: null,
      });
    });

    it('does not mention an offer the session never had', () => {
      const hint = (credentialConfigurationIds: string[]) =>
        sessionResult(session({ status: 'active', credentialConfigurationIds, lastIssuanceError }))
          ?.hint;
      expect(hint([])).toContain('start again in the wallet');
      expect(hint(['membership'])).toContain('create a new offer');
    });

    it('does not say that the credentials of an expired session were issued', () => {
      expect(
        sessionResult(session({ status: 'expired', consumed: true, lastIssuanceError }))
      ).toMatchObject({
        title: 'Session expired after a refused credential request',
        message: null,
        refusedRequest,
        hint: null,
      });
    });

    it.each([
      ['completed', 'Credentials issued'],
      ['failed', 'Issuance failed'],
      ['cancelled', 'Session cancelled'],
    ] as const)('keeps it below the result of a %s session', (status, title) => {
      expect(sessionResult(session({ status, lastIssuanceError }))).toMatchObject({
        title,
        refusedRequest,
      });
    });

    it('does not say that a cancelled offer was never redeemed', () => {
      expect(sessionResult(session({ status: 'cancelled', lastIssuanceError }))?.message).toContain(
        'before the wallet completed the issuance'
      );
    });

    it('points to the logs for an unexpected failure', () => {
      expect(
        sessionResult(
          session({
            status: 'active',
            lastIssuanceError: { ...lastIssuanceError, message: 'Internal error' },
          })
        )?.refusedRequest?.message
      ).toContain('Logs tab');
    });
  });

  it("shows the wallet's own text for a wallet error and asks to check the request", () => {
    const result = sessionResult(
      session({
        status: 'failed',
        requestId: 'check-in',
        errorReason: 'Wallet error: invalid_request: MissingRequiredRegistrationCertificate',
        failureCode: 'invalid_request',
        outcome: {
          result: 'failed',
          source: 'wallet',
          error: 'invalid_request',
          message: 'Wallet error: invalid_request: MissingRequiredRegistrationCertificate',
          description: 'MissingRequiredRegistrationCertificate',
        },
      })
    );

    expect(result).toMatchObject({
      tone: 'error',
      title: 'The wallet rejected the request',
      message: null,
      walletDescription: 'MissingRequiredRegistrationCertificate',
      code: 'invalid_request',
      checkRequest: true,
    });
  });

  it('keeps the message of a wallet error without a description', () => {
    const result = sessionResult(
      session({
        status: 'failed',
        requestId: 'check-in',
        outcome: {
          result: 'failed',
          source: 'wallet',
          error: 'vp_formats_not_supported',
          message: 'Wallet error: vp_formats_not_supported',
        },
      })
    );

    expect(result).toMatchObject({
      message: 'Wallet error: vp_formats_not_supported',
      walletDescription: null,
      code: 'vp_formats_not_supported',
    });
  });

  it('says the user declined, without asking to check the request', () => {
    const result = sessionResult(
      session({
        status: 'failed',
        requestId: 'check-in',
        failureCode: 'access_denied',
        outcome: { result: 'failed', source: 'wallet', error: 'access_denied' },
      })
    );

    expect(result).toMatchObject({
      title: 'The user declined the request in the wallet',
      message: null,
      checkRequest: false,
    });
  });

  it.each([
    ['credential_deleted', 'The wallet user rejected the credential'],
    ['credential_failure', 'The wallet could not store the credential'],
  ])("titles the wallet's %s notification of an issuance with its message", (code, title) => {
    const result = sessionResult(
      session({
        status: 'failed',
        failureCode: code,
        outcome: {
          result: 'failed',
          source: 'wallet',
          error: code,
          message: title,
          description: 'Why',
        },
      })
    );

    expect(result).toMatchObject({
      tone: 'error',
      title,
      walletDescription: 'Why',
      checkRequest: false,
    });
    expect(result?.message).toContain('Revoke it under Credential Status');
  });

  it('shows the verifier message and falls back to the outcome error code', () => {
    const result = sessionResult(
      session({
        status: 'failed',
        requestId: 'age',
        errorReason: 'older text',
        outcome: {
          result: 'failed',
          source: 'verifier',
          error: 'trust_chain_not_trusted',
          message: 'Not trusted',
        },
      })
    );

    expect(result).toMatchObject({
      title: 'Verification failed',
      message: 'Not trusted',
      code: 'trust_chain_not_trusted',
      checkRequest: false,
    });
  });

  it('falls back to errorReason when there is no outcome', () => {
    expect(sessionResult(session({ status: 'failed', errorReason: 'Broke' }))).toMatchObject({
      title: 'Issuance failed',
      message: 'Broke',
      code: null,
    });
  });

  it('names a finished issuance and presentation', () => {
    expect(sessionResult(session({ status: 'completed' }))?.title).toBe('Credentials issued');
    expect(sessionResult(session({ status: 'completed', requestId: 'x' }))?.title).toBe(
      'Verification succeeded'
    );
  });

  it('does not speak of an offer when the wallet started the issuance', () => {
    for (const status of ['expired', 'cancelled'] as const) {
      const own = sessionResult(session({ status, credentialConfigurationIds: [] }));
      expect(own?.message).not.toContain('offer');
      // The built-in server records only what the wallet requested.
      const builtIn = sessionResult(session({ status, requestedConfigurationIds: ['pid'] }));
      expect(builtIn?.message).toBe(own?.message);
      const offered = sessionResult(session({ status, credentialConfigurationIds: ['pid'] }));
      expect(offered?.message).toContain('offer');
    }
  });

  it('explains an expiry and names a cancellation', () => {
    expect(sessionResult(session({ status: 'expired', requestId: 'x' }))?.message).toBe(
      'No wallet answered the request before it expired.'
    );
    expect(sessionResult(session({ status: 'expired' }))?.title).toBe('Session expired');
    expect(sessionResult(session({ status: 'expired', consumed: true }))?.title).toBe(
      'Credentials issued, not confirmed'
    );
    expect(sessionResult(session({ status: 'cancelled' }))).toMatchObject({
      tone: 'neutral',
      title: 'Session cancelled',
      message: 'It was cancelled before a wallet redeemed the offer. No reason was given.',
      cancelReason: null,
    });
  });

  it('says a cancelled presentation request had no answer yet', () => {
    expect(
      sessionResult(session({ status: 'cancelled', requestId: 'age-check' }))?.message
    ).toMatch(/^It was cancelled before a wallet answered the request\./);
  });

  it('falls back to a generic title for a wallet notification without message or description', () => {
    expect(
      sessionResult(
        session({
          status: 'failed',
          outcome: { result: 'failed', source: 'wallet', error: 'credential_failure' },
        })
      )
    ).toMatchObject({ title: 'The wallet reported an error', walletDescription: null });
  });

  it('shows the reason the operator gave for a cancellation', () => {
    expect(
      sessionResult(session({ status: 'cancelled', cancelReason: 'Sent to the wrong person' }))
    ).toMatchObject({
      message: 'It was cancelled before a wallet redeemed the offer.',
      cancelReason: 'Sent to the wrong person',
    });
  });

  it('has a result exactly for the finished statuses', () => {
    for (const status of ['active', 'fetched', 'completed', 'expired', 'failed', 'cancelled']) {
      expect(!!sessionResult(session({ status: status as Session['status'] }))).toBe(
        isFinishedSession(status)
      );
    }
  });
});

describe('sessionStatusLabel', () => {
  it('capitalizes known statuses and keeps unknown ones', () => {
    expect(sessionStatusLabel('failed')).toBe('Failed');
    expect(sessionStatusLabel('active')).toBe('Active');
    expect(sessionStatusLabel(undefined)).toBe('Unknown');
    expect(sessionStatusLabel('weird')).toBe('weird');
  });
});

describe('sessionStatusClass', () => {
  it('names the badge tone of a status and nothing for a status that is not a string', () => {
    expect(sessionStatusClass('failed')).toBe('status-failed');
    expect(sessionStatusClass('fetched')).toBe('status-fetched');
    expect(sessionStatusClass({ status: 'failed' })).toBe('');
  });
});
