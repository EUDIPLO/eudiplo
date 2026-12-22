import type { SessionData } from "../../../../session/domain/session-data.js";
import { offeredConfigurationIds } from "../domain/offered-configuration-ids.js";

export type CredentialAuthorizationErrorCode =
    | "invalid_credential_request"
    | "unknown_credential_identifier";

export class CredentialAuthorizationError extends Error {
    constructor(
        readonly code: CredentialAuthorizationErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "CredentialAuthorizationError";
    }
}

export interface ResolveAuthorizedCredentialConfigurationInput {
    credentialIdentifier?: string;
    credentialConfigurationId?: string;
    authorizationDetails?: unknown;
}

export class ResolveAuthorizedCredentialConfiguration {
    execute(input: ResolveAuthorizedCredentialConfigurationInput): string {
        const credentialConfigurationId = input.credentialIdentifier
            ? this.resolveIdentifier(
                  input.credentialIdentifier,
                  input.authorizationDetails,
              )
            : input.credentialConfigurationId;

        if (!credentialConfigurationId) {
            throw new CredentialAuthorizationError(
                "invalid_credential_request",
                "Credential configuration identifier is missing",
            );
        }

        this.enforceAuthorizationDetails(
            input.authorizationDetails,
            credentialConfigurationId,
        );
        return credentialConfigurationId;
    }

    private resolveIdentifier(
        credentialIdentifier: string,
        authorizationDetails: unknown,
    ): string {
        const details = Array.isArray(authorizationDetails)
            ? authorizationDetails
            : [];
        const matching = details.find(
            (detail): detail is Record<string, unknown> =>
                typeof detail === "object" &&
                detail !== null &&
                Array.isArray(
                    (detail as Record<string, unknown>).credential_identifiers,
                ) &&
                (
                    (detail as Record<string, unknown>)
                        .credential_identifiers as unknown[]
                ).includes(credentialIdentifier),
        );

        if (
            !matching ||
            typeof matching.credential_configuration_id !== "string"
        ) {
            throw new CredentialAuthorizationError(
                "unknown_credential_identifier",
                `Credential identifier '${credentialIdentifier}' is unknown`,
            );
        }
        return matching.credential_configuration_id;
    }

    private enforceAuthorizationDetails(
        authorizationDetails: unknown,
        requestedCredentialConfigurationId: string,
    ): void {
        if (!hasAuthorizationDetails(authorizationDetails)) return;

        const authorized = authorizationDetails
            .filter(
                (detail): detail is Record<string, unknown> =>
                    typeof detail === "object" &&
                    detail !== null &&
                    (detail as Record<string, unknown>).type ===
                        "openid_credential",
            )
            .map((detail) => detail.credential_configuration_id)
            .filter((id): id is string => typeof id === "string");

        if (authorized.length === 0) {
            throw new CredentialAuthorizationError(
                "invalid_credential_request",
                "Access token is not authorized for any credential configuration",
            );
        }
        if (!authorized.includes(requestedCredentialConfigurationId)) {
            throw new CredentialAuthorizationError(
                "invalid_credential_request",
                `Access token is not authorized for credential_configuration_id '${requestedCredentialConfigurationId}'`,
            );
        }
    }
}

/** A token without `authorization_details`, or with an empty list, names no configuration. */
function hasAuthorizationDetails(
    authorizationDetails: unknown,
): authorizationDetails is unknown[] {
    return (
        Array.isArray(authorizationDetails) && authorizationDetails.length > 0
    );
}

/**
 * Limits a token of an external authorization server that carries no
 * `authorization_details` to the configurations of its offer. The servers of
 * EUDIPLO put the granted configurations into every token; an external one
 * may know the offer only by its `issuer_state`.
 * @throws CredentialAuthorizationError when the offer does not name the configuration
 */
export function assertExternalTokenWithinOffer(
    session: Pick<
        SessionData,
        "credentialConfigurationIds" | "credentialPayload"
    >,
    authorizationDetails: unknown,
    credentialConfigurationId: string,
): void {
    if (hasAuthorizationDetails(authorizationDetails)) return;
    if (offeredConfigurationIds(session).includes(credentialConfigurationId))
        return;
    throw new CredentialAuthorizationError(
        "invalid_credential_request",
        `Access token is not authorized for credential_configuration_id '${credentialConfigurationId}': its credential offer does not name it`,
    );
}
