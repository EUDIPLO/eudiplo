import { Injectable } from "@nestjs/common";
import type {
    CredentialIssuanceContext,
    CredentialIssuerFormat,
} from "../domain/credential-issuer-format.js";
import { CredentialFormat } from "../entities/credential.entity.js";
import { MdocIssuerService } from "../issuer/mdoc-issuer/mdoc-issuer.service.js";

@Injectable()
export class MdocCredentialIssuerFormat implements CredentialIssuerFormat {
    readonly format = CredentialFormat.MSO_MDOC;

    constructor(private readonly issuer: MdocIssuerService) {}

    async issue(context: CredentialIssuanceContext): Promise<string> {
        // An mDOC always carries its device key, so its requests always
        // carry a key proof (`requiresKeyProof`).
        if (!context.holderKey) {
            throw new Error("An mDOC needs the device key of a key proof");
        }
        return this.issuer.issue({
            credentialConfiguration: context.credentialConfiguration,
            deviceKey: context.holderKey,
            session: context.session,
            claims: context.claims,
            issuancePolicy: context.issuancePolicy,
            offerLifetimeSeconds: context.offerLifetimeSeconds,
            sourceValidUntil: context.sourceValidUntil,
            issuanceSetId: context.issuanceSetId,
            walletUnit: context.walletUnit,
            issuedStatusEntries: context.issuedStatusEntries,
        });
    }
}
