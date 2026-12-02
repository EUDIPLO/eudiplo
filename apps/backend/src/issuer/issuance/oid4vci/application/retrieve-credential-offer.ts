import type { CredentialOfferObject } from "@openid4vc/openid4vci";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { assertSessionUsable } from "../../../../session/domain/session-usability.js";
import {
    type DisabledCredentialConfigurations,
    NONE_DISABLED,
} from "../ports/disabled-credential-configurations.js";

export interface CredentialOfferSettings {
    allowMultipleConsumption: boolean;
}

export class CredentialOfferNotFound extends Error {
    constructor(options?: ErrorOptions) {
        super("Credential offer not found", options);
        this.name = "CredentialOfferNotFound";
    }
}

export class RetrieveCredentialOffer {
    constructor(
        private readonly sessions: Pick<
            SessionStore,
            "findCredentialOffer" | "consumeCredentialOffer"
        >,
        private readonly settings: CredentialOfferSettings,
        private readonly disabledConfigurations: DisabledCredentialConfigurations = NONE_DISABLED,
    ) {}

    /**
     * @throws CredentialOfferNotFound when the session or its offer is
     * missing, or the offer names a disabled credential configuration: the
     * published metadata no longer lists it, which an offer must match
     * (OID4VCI 1.0 Section 4.1.1)
     * @throws SessionNotUsable when the offer expired or the session is finished
     */
    async execute(
        tenantId: string,
        walletReference: string,
    ): Promise<CredentialOfferObject | null> {
        // Preserve the existing endpoint's lookup-failure mapping, including
        // persistence failures, while retaining the cause for diagnostics.
        const session = await this.sessions
            .findCredentialOffer(tenantId, walletReference)
            .catch((cause: unknown) => {
                throw new CredentialOfferNotFound({ cause });
            });
        if (!session) throw new CredentialOfferNotFound();
        assertSessionUsable(session, new Date());
        if (
            (
                await this.disabledConfigurations.disabledAmong(
                    tenantId,
                    session.offer?.credential_configuration_ids ?? [],
                )
            ).length > 0
        ) {
            throw new CredentialOfferNotFound();
        }

        if (!this.settings.allowMultipleConsumption) {
            if (
                !session.offer ||
                !(await this.sessions.consumeCredentialOffer(
                    tenantId,
                    session.id,
                ))
            ) {
                throw new CredentialOfferNotFound();
            }
        }

        // Multiple-consumption mode historically returns an empty response for
        // an existing session without an offer. Preserve that behavior here.
        return session.offer;
    }
}
