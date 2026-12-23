import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionStore } from "../../../../../session/application/session-store.js";
import {
    assertSessionUsable,
    SessionNotUsable,
} from "../../../../../session/domain/session-usability.js";
import { offeredConfigurationIds } from "../../domain/offered-configuration-ids.js";
import { mayAuthorizeOffer } from "../domain/offer-redemption.js";

export class InvalidIssuerState extends Error {
    constructor(options?: ErrorOptions) {
        super("Invalid issuer_state", options);
        this.name = "InvalidIssuerState";
    }
}

/**
 * The offer session that an authorization request's `issuer_state` names:
 * its ID and the credential configurations it offers. The `issuer_state` is
 * the offer's wallet reference, never its session ID; from here on the
 * session ID stands for the offer.
 * @throws InvalidIssuerState when no usable offer has this wallet reference,
 *   it was redeemed already, or the server `serverId` may not redeem it
 */
export class ResolveIssuerState {
    constructor(
        private readonly sessions: Pick<
            SessionStore,
            "getIssuanceForWalletReference"
        >,
    ) {}

    async execute(
        tenantId: string,
        issuerState: string,
        serverId: string,
        now = new Date(),
    ): Promise<{ id: string; configurationIds: string[] }> {
        try {
            const offer = await this.sessions.getIssuanceForWalletReference(
                tenantId,
                issuerState,
            );
            assertSessionUsable(offer, now);
            // Redeemed: a further login could only change what the wallet
            // that holds its tokens gets.
            if (offer.consumed || !mayAuthorizeOffer(offer, serverId))
                throw new InvalidIssuerState();
            return {
                id: offer.id,
                configurationIds: offeredConfigurationIds(offer),
            };
        } catch (error) {
            if (
                error instanceof SessionNotFound ||
                error instanceof SessionNotUsable
            )
                throw new InvalidIssuerState({ cause: error });
            throw error;
        }
    }
}
