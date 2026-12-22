import { Injectable } from "@nestjs/common";
import { CREDENTIAL_POLICY_OID_CLAIM } from "../../issuance-policy/domain/issuance-policy.js";
import type {
    CredentialIssuanceContext,
    CredentialIssuerFormat,
} from "../domain/credential-issuer-format.js";
import { CredentialFormat } from "../entities/credential.entity.js";
import { SdjwtvcIssuerService } from "../issuer/sdjwtvc-issuer/sdjwtvc-issuer.service.js";

@Injectable()
export class SdjwtvcCredentialIssuerFormat implements CredentialIssuerFormat {
    readonly format = CredentialFormat.SD_JWT_VC;

    constructor(private readonly issuer: SdjwtvcIssuerService) {}

    issue(context: CredentialIssuanceContext): Promise<string> {
        return this.issuer.issue({
            credentialConfiguration: context.credentialConfiguration,
            holderCnf: context.holderKey,
            session: context.session,
            claims: context.issuancePolicy
                ? {
                      ...context.claims,
                      [CREDENTIAL_POLICY_OID_CLAIM]: context.issuancePolicy.oid,
                  }
                : context.claims,
            issuancePolicy: context.issuancePolicy,
            offerLifetimeSeconds: context.offerLifetimeSeconds,
            sourceValidUntil: context.sourceValidUntil,
            federationEntityId: context.federationEntityId,
            federationTrustChain: context.federationTrustChain,
            issuanceSetId: context.issuanceSetId,
            walletUnit: context.walletUnit,
            issuedStatusEntries: context.issuedStatusEntries,
        });
    }
}
