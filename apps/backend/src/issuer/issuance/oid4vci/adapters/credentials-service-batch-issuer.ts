import type { Jwk } from "@owf/jose";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { CredentialsService } from "../../../configuration/credentials/credentials.service.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import type { CredentialBatchIssuer } from "../ports/credential-batch-issuer.js";

export class CredentialsServiceBatchIssuer implements CredentialBatchIssuer {
    constructor(private readonly credentials: CredentialsService) {}

    issue(
        credentialConfigurationId: string,
        holderKey: Jwk | undefined,
        session: SessionData,
        claims?: Record<string, unknown>,
        issuanceSetId?: string,
        walletUnit?: WalletUnitReference,
        issuedStatusEntries?: IssuedStatusEntry[],
        validUntil?: Date,
    ): Promise<string> {
        return this.credentials.getCredential(
            credentialConfigurationId,
            holderKey,
            session,
            claims,
            issuanceSetId,
            walletUnit,
            issuedStatusEntries,
            validUntil,
        );
    }
}
