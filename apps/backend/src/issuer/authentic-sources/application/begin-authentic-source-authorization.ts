import { randomBytes } from "node:crypto";
import {
    AuthenticSourceAuthorizationFailed,
    authenticSourceCookieName,
    sha256,
} from "../domain/authentic-source-authorization.js";
import type { AuthenticSourceAuthorizations } from "../ports/authentic-source-authorizations.js";
import type { AuthenticSourceClient } from "../ports/authentic-source-client.js";
import type { AuthenticSourceConfigs } from "../ports/authentic-source-configs.js";
import type { AuthenticSourceSteps } from "../ports/authentic-source-steps.js";

/** How long the person has to sign in at the authentic source. */
export const AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS = 600;

function randomSecret(): string {
    return randomBytes(32).toString("base64url");
}

/**
 * Starts the authentic source authorization step of an interactive
 * authorization: the wallet opened the `request_uri` of the step at the
 * authorization endpoint. The person is sent to the authorization server of
 * the authentic source; the state, PKCE verifier and nonce are stored for
 * the callback, bound to the browser by a secret only its cookie holds.
 */
export class BeginAuthenticSourceAuthorization {
    constructor(
        private readonly steps: AuthenticSourceSteps,
        private readonly configs: AuthenticSourceConfigs,
        private readonly authorizations: AuthenticSourceAuthorizations,
        private readonly client: AuthenticSourceClient,
        private readonly callbackUrl: (tenantId: string) => string,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    /**
     * @returns undefined when the `request_uri` names no authentic source
     * step (an ordinary pushed authorization request) or a `client_id`
     * other than the wallet's; otherwise where to
     * send the browser and the secret for its cookie
     * @throws AuthenticSourceAuthorizationFailed
     */
    async execute(
        tenantId: string,
        requestUri: string,
        clientId?: string,
    ): Promise<
        | { location: string; browserSecret: string; cookieName: string }
        | undefined
    > {
        const now = this.clock();
        const step = await this.steps.take(tenantId, requestUri, clientId, now);
        if (!step) return undefined;
        if (!step.sessionId) {
            throw new AuthenticSourceAuthorizationFailed(
                "An authentic source authorization needs an offer of the issuer (issuer_state)",
            );
        }
        const source = await this.configs.find(tenantId, step.sourceId);
        if (!source) {
            throw new AuthenticSourceAuthorizationFailed(
                `Authentic source "${step.sourceId}" is not configured`,
            );
        }
        const state = randomSecret();
        const browserSecret = randomSecret();
        const codeVerifier = randomSecret();
        const nonce = randomSecret();
        await this.authorizations.createPending({
            tenantId,
            sessionId: step.sessionId,
            sourceId: source.id,
            authSession: step.authSession,
            request: { codeVerifier, nonce },
            stateHash: sha256(state),
            browserHash: sha256(browserSecret),
            expiresAt: new Date(
                now.getTime() +
                    AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS * 1000,
            ),
        });
        const location = await this.client
            .authorizationUrl(tenantId, source, {
                redirectUri: this.callbackUrl(tenantId),
                state,
                codeChallenge: sha256(codeVerifier),
                nonce,
            })
            .catch((error: unknown) => {
                if (error instanceof AuthenticSourceAuthorizationFailed)
                    throw error;
                // The cause (a key chain, an unreachable server) is for the
                // operator; the browser gets a generic reason.
                throw new AuthenticSourceAuthorizationFailed(
                    "The authorization request to the authentic source failed",
                    { cause: error },
                );
            });
        return {
            location,
            browserSecret,
            cookieName: authenticSourceCookieName(state),
        };
    }
}
