import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import { disabledGrantDescription } from "../../domain/disabled-configuration-grant.js";
import type { DisabledCredentialConfigurations } from "../../ports/disabled-credential-configurations.js";
import { storedConfigurationIds } from "../domain/authorization-details.js";
import type { ChainedAsSession } from "../domain/chained-as-session.js";
import { OAuthError } from "../domain/oauth-error.js";

/**
 * Refuses a code or refresh token of a chained or OID4VP-based authorization
 * server that covers a disabled credential configuration: one of a sealed
 * refresh token, of the offer, or of the granted `authorization_details`.
 *
 * @throws OAuthError `invalid_grant`
 */
export async function assertNoDisabledGrant(
    ports: {
        sessions: Pick<SessionStore, "getForTenant">;
        disabledConfigurations: DisabledCredentialConfigurations;
    },
    tenantId: string,
    session: Pick<ChainedAsSession, "issuerState" | "authorizationDetails">,
    grant: "refresh_token" | "code",
    sealedConfigurationIds: readonly string[] = [],
): Promise<void> {
    const offer = session.issuerState
        ? await ports.sessions
              .getForTenant(tenantId, session.issuerState)
              // The issuance session may be deleted by now; any other
              // failure must not skip the check.
              .catch((error: unknown) => {
                  if (error instanceof SessionNotFound) return undefined;
                  throw error;
              })
        : undefined;
    const ids = [
        ...sealedConfigurationIds,
        ...(offer?.credentialConfigurationIds ?? []),
        ...storedConfigurationIds(session.authorizationDetails),
    ];
    const disabled = await ports.disabledConfigurations.disabledAmong(
        tenantId,
        ids,
    );
    if (disabled.length > 0)
        throw new OAuthError(
            "invalid_grant",
            disabledGrantDescription(grant, disabled),
        );
}
