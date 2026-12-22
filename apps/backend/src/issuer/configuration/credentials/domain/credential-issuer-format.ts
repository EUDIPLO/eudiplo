import type { Jwk } from "@owf/jose";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import type { CredentialConfiguration } from "./credential-configuration.js";

/** An issuance policy in the version a credential is issued under. */
export interface AppliedIssuancePolicy {
    id: string;
    version: number;
    oid: string;
}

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
     * The configuration's issuance policy in the version that applies: the
     * format adds its OID to the credential (`credential_policy_oid`) and
     * records the policy with the credential's evidence.
     */
    issuancePolicy?: AppliedIssuancePolicy;
    /**
     * Receives the status entry of the signed credential, if it has one, so
     * that a caller that discards the credential can release the entry. A
     * failed signing releases its entry itself.
     */
    issuedStatusEntries?: IssuedStatusEntry[];
    /**
     * Credential lifetime in seconds the offer set for this configuration
     * (`credentialLifetimeSeconds`). It only shortens the configuration's
     * lifetime: see `effectiveCredentialLifetime`.
     */
    offerLifetimeSeconds?: number;
    /**
     * When the data of the claim source stops being valid (`valid_until`):
     * the credential expires then at the latest.
     */
    sourceValidUntil?: Date;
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
