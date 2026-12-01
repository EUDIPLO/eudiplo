import type { Jwk } from "@owf/jose";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import type { CredentialConfiguration } from "./credential-configuration.js";

export interface CredentialIssuanceContext {
    credentialConfiguration: CredentialConfiguration;
    /**
     * The key the wallet proved possession of; absent when the configuration
     * needs no key proof (`requiresKeyProof`).
     */
    holderKey?: Jwk;
    session: SessionData;
    claims: Record<string, unknown>;
    federationEntityId?: string;
    /** Trust chain for the `trust_chain` header of federation credentials. */
    federationTrustChain?: () => Promise<string[] | undefined>;
    issuanceSetId?: string;
    /** Wallet unit attestation that attested `holderKey`, if any. */
    walletUnit?: WalletUnitReference;
    /**
     * OID of the configuration's issuance policy, which the format adds to
     * the credential (`credential_policy_oid`), if any.
     */
    policyOid?: string;
}

export interface CredentialIssuerFormat {
    readonly format: string;
    issue(context: CredentialIssuanceContext): Promise<string>;
}

export class UnsupportedCredentialFormat extends Error {
    constructor(format: string) {
        super(`Unsupported credential format '${format}'`);
        this.name = "UnsupportedCredentialFormat";
    }
}
