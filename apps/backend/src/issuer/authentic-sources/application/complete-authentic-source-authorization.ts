import { EVENT_REASONS } from "../../../event-register/domain/event-reasons.js";
import type { EventRecorder } from "../../../event-register/ports/event-recorder.js";
import {
    AuthenticSourceAuthorizationFailed,
    sha256,
    type WalletError,
} from "../domain/authentic-source-authorization.js";
import type { AuthenticSourceAuthorizations } from "../ports/authentic-source-authorizations.js";
import type { AuthenticSourceClient } from "../ports/authentic-source-client.js";
import type { AuthenticSourceConfigs } from "../ports/authentic-source-configs.js";
import type {
    AuthenticSourceSteps,
    WalletReturn,
} from "../ports/authentic-source-steps.js";

export interface AuthenticSourceCallback {
    tenantId: string;
    state?: string;
    code?: string;
    error?: string;
    iss?: string;
    /** The secret of the browser's cookie. */
    browserSecret?: string;
}

/** OAuth error codes are ASCII without quotes or backslashes (RFC 6749 clause 4.1.2.1). */
function safeErrorCode(error: string): string {
    return /^[\x20-\x21\x23-\x5B\x5D-\x7E]{1,64}$/.test(error)
        ? error
        : "invalid error code";
}

/**
 * Completes the authentic source authorization at the callback of its
 * authorization server: only in the browser that started it, once per
 * state. The code is exchanged for a DPoP-bound token, which is stored for
 * the session, and the interactive authorization step is completed.
 */
export class CompleteAuthenticSourceAuthorization {
    constructor(
        private readonly configs: AuthenticSourceConfigs,
        private readonly authorizations: AuthenticSourceAuthorizations,
        private readonly client: AuthenticSourceClient,
        private readonly steps: AuthenticSourceSteps,
        private readonly events: EventRecorder,
        private readonly callbackUrl: (tenantId: string) => string,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    /**
     * @returns the wallet's `redirect_uri` and `state`, if its interactive
     * authorization request had them
     * @throws AuthenticSourceAuthorizationFailed
     */
    async execute(callback: AuthenticSourceCallback): Promise<WalletReturn> {
        const { tenantId } = callback;
        if (!callback.state || !callback.browserSecret) {
            throw new AuthenticSourceAuthorizationFailed(
                "This authorization was not started in this browser",
            );
        }
        const now = this.clock();
        const pending = await this.authorizations.consumePending(
            tenantId,
            sha256(callback.state),
            sha256(callback.browserSecret),
            now,
        );
        if (!pending) {
            throw new AuthenticSourceAuthorizationFailed(
                "This authorization is unknown, expired, already used or was started in another browser",
            );
        }
        const fail = async (
            reason: string,
            walletError: WalletError = "access_denied",
            cause?: unknown,
        ): Promise<never> => {
            await this.events.recordQuietly({
                tenantId,
                type: "authentic_source.authorized",
                outcome: "failure",
                sessionId: pending.sessionId,
                // The reason can hold what the authentic source answered.
                reason: EVENT_REASONS.authenticSourceFailed,
                diagnosis: reason,
                details: { authenticSourceId: pending.sourceId },
            });
            throw new AuthenticSourceAuthorizationFailed(reason, {
                cause,
                walletError,
                authorization: {
                    sessionId: pending.sessionId,
                    sourceId: pending.sourceId,
                },
                walletReturn: await this.steps
                    .walletReturn(tenantId, pending.authSession)
                    .catch(() => undefined),
            });
        };
        const source = await this.configs.find(tenantId, pending.sourceId);
        if (!source) {
            return fail(
                `Authentic source "${pending.sourceId}" is not configured`,
                "server_error",
            );
        }
        if (callback.error) {
            return fail(
                `The authentic source refused the authorization: ${safeErrorCode(callback.error)}`,
            );
        }
        // RFC 9207: an `iss` other than the issuer is a mix-up.
        if (
            callback.iss === undefined
                ? source.requireIssParameter === true
                : callback.iss !== source.issuer
        ) {
            return fail(
                "The callback does not name the issuer of the authentic source",
            );
        }
        if (!callback.code) {
            return fail("The callback has no authorization code");
        }
        let exchanged: Awaited<
            ReturnType<AuthenticSourceClient["exchangeCode"]>
        >;
        try {
            exchanged = await this.client.exchangeCode(tenantId, source, {
                code: callback.code,
                codeVerifier: pending.request.codeVerifier,
                redirectUri: this.callbackUrl(tenantId),
                nonce: pending.request.nonce,
            });
        } catch (error) {
            if (error instanceof AuthenticSourceAuthorizationFailed)
                return fail(error.message, "server_error");
            // The cause (a key chain, an unreachable server) is for the
            // operator; the browser gets a generic reason.
            return fail(
                "The token request to the authentic source failed",
                "server_error",
                error,
            );
        }
        await this.authorizations.saveToken(
            pending.id,
            exchanged.token,
            new Date(now.getTime() + exchanged.expiresInSeconds * 1000),
        );
        const step = await this.steps.complete(
            tenantId,
            pending.authSession,
            now,
        );
        if (!step) {
            return fail("The interactive authorization of the wallet expired");
        }
        await this.events.record({
            tenantId,
            type: "authentic_source.authorized",
            outcome: "success",
            sessionId: pending.sessionId,
            details: { authenticSourceId: pending.sourceId },
        });
        return step;
    }
}
