import { SessionNotFound } from "../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { isBoundToExternalUser } from "../../../../session/domain/external-authorization.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import {
    AUTHORIZATION_SERVER_ID_CLAIM,
    AUTHORIZATION_SERVER_UPSTREAM_CLAIM,
    AUTHORIZATION_SERVER_UPSTREAM_CLIENT_CLAIM,
} from "../authorization/domain/chained-as-session.js";
import {
    notAuthorizedBy,
    notAuthorizedDescription,
} from "../domain/credential-authorization-servers.js";
import type { CredentialAuthorizationServerBindings } from "../ports/credential-authorization-server-bindings.js";
import type { CredentialAuthorizationSources } from "../ports/credential-authorization-sources.js";
import { ClassifyAuthorizationServerToken } from "./classify-authorization-server-token.js";

export class CredentialSessionAuthorizationDenied extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CredentialSessionAuthorizationDenied";
    }
}

export interface VerifiedCredentialToken extends Record<string, unknown> {
    iss: string;
    sub: string;
    jti?: string;
}

/** The session an access token claims to belong to, and how it was derived. */
export type CredentialTokenSessionReference =
    | {
          kind: "local";
          sessionId: string;
          /** The entry that issued the token, when one is configured. */
          authorizationServerId: string | undefined;
      }
    | {
          kind: "chained";
          sessionId: string;
          /** The token was issued by the tenant's legacy chained AS. */
          viaChainedIssuer: boolean;
          /** The entry that issued the token, when one is configured. */
          authorizationServerId: string | undefined;
      }
    | {
          kind: "external";
          /** The session's wallet reference, from the binding claim. */
          walletReference: string;
          authorizationServerId: string;
      };

/**
 * Correlates an already verified access token with the tenant session it was
 * issued for, without resolving claims or binding external identities:
 * local tokens carry the session id in `sub`, chained tokens in
 * `issuer_state`, and external tokens carry the session's wallet reference
 * (the offer's `issuer_state`) in the configured binding claim.
 */
export class CorrelateCredentialTokenSession {
    constructor(
        private readonly sources: Pick<
            CredentialAuthorizationSources,
            | "tokenIssuers"
            | "externalServer"
            | "authorizationServerId"
            | "chainedAuthorizationServerId"
        >,
        private readonly sessions: Pick<
            SessionStore,
            "getForTenant" | "getIssuanceForWalletReference"
        >,
        private readonly bindings: CredentialAuthorizationServerBindings,
    ) {}

    /**
     * Refuses a token of an authorization server that the credential
     * configuration does not allow (`authorizationServers`). Decided at the
     * credential and deferred credential endpoints for every flow: the
     * wallet chooses the authorization server, and the checks of offers and
     * authorization requests do not see a configuration that was bound
     * later.
     *
     * @param reference the result of {@link execute} for the token
     * @throws CredentialSessionAuthorizationDenied
     */
    async assertServerAuthorizes(
        tenantId: string,
        reference: CredentialTokenSessionReference,
        credentialConfigurationId: string,
    ): Promise<void> {
        const refused = notAuthorizedBy(
            await this.bindings.boundAmong(tenantId, [
                credentialConfigurationId,
            ]),
            reference.authorizationServerId,
        );
        if (refused.length > 0)
            throw new CredentialSessionAuthorizationDenied(
                notAuthorizedDescription(refused),
            );
    }

    /**
     * The `chained` entry a token of the tenant's chained issuer counts for.
     * Every `chained` entry issues tokens under that issuer, so the token
     * names its entry and the upstream of its login. One that names none
     * (issued before the claims existed) counts for no entry: resolving it
     * by issuer would credit the entry that is first now.
     */
    private chainedEntryOf(
        tenantId: string,
        token: VerifiedCredentialToken,
    ): Promise<string | undefined> {
        const text = (claim: string) => {
            const value = token[claim];
            return typeof value === "string" ? value : undefined;
        };
        return this.sources.chainedAuthorizationServerId(
            tenantId,
            text(AUTHORIZATION_SERVER_ID_CLAIM),
            text(AUTHORIZATION_SERVER_UPSTREAM_CLAIM),
            text(AUTHORIZATION_SERVER_UPSTREAM_CLIENT_CLAIM),
        );
    }

    /** @throws CredentialSessionAuthorizationDenied when the token names no session. */
    async execute(
        tenantId: string,
        token: VerifiedCredentialToken,
    ): Promise<CredentialTokenSessionReference> {
        const issuers = await this.sources.tokenIssuers(tenantId);
        const kind = new ClassifyAuthorizationServerToken().execute({
            ...issuers,
            tokenIssuer: token.iss,
        });
        if (kind === "chained") {
            const issuerState = token.issuer_state as string | undefined;
            if (!issuerState)
                throw new CredentialSessionAuthorizationDenied(
                    "Chained AS token is missing issuer_state claim",
                );
            const viaChainedIssuer = token.iss === issuers.chainedIssuer;
            return {
                kind,
                sessionId: issuerState,
                viaChainedIssuer,
                authorizationServerId: viaChainedIssuer
                    ? await this.chainedEntryOf(tenantId, token)
                    : await this.sources.authorizationServerId(
                          tenantId,
                          token.iss,
                      ),
            };
        }
        if (kind === "external") {
            const server = await this.sources.externalServer(
                tenantId,
                token.iss,
            );
            if (!server.advertised)
                throw new CredentialSessionAuthorizationDenied(
                    `Token issuer '${token.iss}' is not a configured authorization server`,
                );
            if (!server.configuration)
                throw new CredentialSessionAuthorizationDenied(
                    `Token issuer '${token.iss}' is not a configured external authorization server`,
                );
            const bindingClaim = server.configuration.bindingClaim;
            const bindingValue = token[bindingClaim ?? ""] as
                | string
                | undefined;
            if (!bindingClaim || !bindingValue)
                throw new CredentialSessionAuthorizationDenied(
                    `External authorization server '${token.iss}' is missing the configured session-binding claim '${bindingClaim ?? "<unset>"}'`,
                );
            return {
                kind,
                walletReference: bindingValue,
                authorizationServerId: server.configuration.id,
            };
        }
        return {
            kind,
            sessionId: token.sub,
            authorizationServerId: await this.sources.authorizationServerId(
                tenantId,
                token.iss,
            ),
        };
    }

    /**
     * Loads the tenant session the token belongs to, for requests made after
     * the credential was issued. External tokens must match the identity
     * already bound to that session; nothing is re-bound, so this also works
     * after the session is no longer active.
     * @throws CredentialSessionAuthorizationDenied when the token names no session or is not bound to it.
     * @throws SessionNotFound when the named session does not exist in the tenant.
     */
    async resolveSession(
        tenantId: string,
        token: VerifiedCredentialToken,
    ): Promise<SessionData> {
        const reference = await this.execute(tenantId, token);
        const session =
            reference.kind === "external"
                ? await this.sessions.getIssuanceForWalletReference(
                      tenantId,
                      reference.walletReference,
                  )
                : await this.sessions.getForTenant(
                      tenantId,
                      reference.sessionId,
                  );
        if (!isBoundTo(reference, token, session))
            throw new CredentialSessionAuthorizationDenied(
                "The access token is not associated with a valid session",
            );
        return session;
    }

    /**
     * Whether the token belongs to the given session of the tenant, with the
     * same rules as {@link resolveSession}.
     */
    async belongsToSession(
        tenantId: string,
        token: VerifiedCredentialToken,
        sessionId: string,
    ): Promise<boolean> {
        let reference: CredentialTokenSessionReference;
        try {
            reference = await this.execute(tenantId, token);
        } catch (error) {
            if (error instanceof CredentialSessionAuthorizationDenied)
                return false;
            throw error;
        }
        if (reference.kind !== "external")
            return reference.sessionId === sessionId;
        try {
            const session = await this.sessions.getForTenant(
                tenantId,
                sessionId,
            );
            return isBoundTo(reference, token, session);
        } catch (error) {
            if (error instanceof SessionNotFound) return false;
            throw error;
        }
    }
}

/** External tokens must carry the identity bound to the session. */
function isBoundTo(
    reference: CredentialTokenSessionReference,
    token: VerifiedCredentialToken,
    session: SessionData,
): boolean {
    if (reference.kind !== "external")
        return session.id === reference.sessionId;
    return (
        session.walletNonce === reference.walletReference &&
        isBoundToExternalUser(session, {
            authorizationServerId: reference.authorizationServerId,
            externalIssuer: token.iss,
            externalSubject: token.sub,
        })
    );
}
