import type { AttestationKind } from "../../../trust/domain/attestation-status-claims.js";
import type { TrustListRef } from "../../../trust/types.js";
import type { WalletUnitReference } from "../../status-list/domain/wallet-unit-reference.js";

/** A status entry of an issued credential. */
export interface CredentialStatusEntry {
    statusListId: string;
    index: number;
}

/**
 * One record of a status entry: a credential has up to one per attestation
 * it follows.
 */
export interface WalletUnitRecordKey extends CredentialStatusEntry {
    /** `key` for the key attestation, `wallet` for the wallet attestation. */
    attestationKind: AttestationKind;
}

/** An issued credential's status entry and a wallet unit attestation it was bound to. */
export interface CredentialBoundToWalletUnit extends WalletUnitRecordKey {
    tenantId: string;
    sessionId: string;
    credentialConfigurationId: string;
    walletUnit: WalletUnitReference;
}

/**
 * How a wallet unit attestation names its status: a Token Status List
 * entry, or an identifier list entry (ETSI TS 119 472-1 EAA-6.2.10.1-14).
 */
export type WalletUnitListMechanism = "statusList" | "identifierList";

/** A list of a wallet provider that records name, in one tenant. */
export interface WalletUnitList {
    tenantId: string;
    mechanism: WalletUnitListMechanism;
    uri: string;
}

/** The wallet unit attestations recorded with issued credentials. */
export interface CredentialWalletUnitStore {
    /** Delete the records of credentials that expired before `now`. */
    deleteExpired(now: Date): Promise<void>;
    /**
     * The status lists and identifier lists named by records of credentials
     * that have not expired, per tenant.
     */
    listLists(now: Date): Promise<WalletUnitList[]>;
    /**
     * One page of the records of credentials that have not expired that
     * name one list, in the order of their status entry and attestation
     * kind, after the record `after`.
     */
    findByList(
        list: WalletUnitList,
        now: Date,
        page: { after?: WalletUnitRecordKey; limit: number },
    ): Promise<CredentialBoundToWalletUnit[]>;
    /** Stop checking these entries, for every attestation they follow. */
    delete(
        tenantId: string,
        entries: readonly CredentialStatusEntry[],
    ): Promise<void>;
}

/** Reads the status of wallet unit attestations from their provider. */
export interface WalletUnitStatusReader {
    /**
     * Read the status of several attestations of one provider in one status
     * list, verifying the list once.
     * @param certificates The `x5c` the attestations are signed under
     * @returns The status value per index
     * @throws Error when the provider is not trusted or the list cannot be
     * fetched, verified or read
     */
    read(
        tenantId: string,
        uri: string,
        certificates: string[],
        indexes: number[],
        trustLists: TrustListRef[],
    ): Promise<Map<number, number>>;
    /**
     * Read which attestations of one provider an identifier list lists,
     * verifying the list once. A listed attestation is revoked.
     * @param certificates The `x5c` the attestations are signed under
     * @param ids The `identifier_list.id` values, base64url
     * @returns The ids of `ids` the list holds
     * @throws Error when the provider is not trusted or the list cannot be
     * fetched, verified or read
     */
    readIdentifierList(
        tenantId: string,
        uri: string,
        certificates: string[],
        ids: string[],
        trustLists: TrustListRef[],
    ): Promise<Set<string>>;
}

/** The status entries of the issued credentials. */
export interface IssuedCredentialStatus {
    /** Current values keyed by `<statusListId>:<index>`; missing lists are left out. */
    currentValues(
        tenantId: string,
        entries: readonly CredentialStatusEntry[],
    ): Promise<Map<string, number>>;
    /** @returns The entries that were revoked by this call */
    revoke(
        tenantId: string,
        entries: readonly CredentialStatusEntry[],
    ): Promise<CredentialStatusEntry[]>;
    /** The status list URI of a credential's status entry. */
    uri(tenantId: string, statusListId: string): string;
}

/** The tenant settings the check depends on. */
export interface WalletUnitRevocationSettingsSource {
    /**
     * The wallet-provider trust lists attestations of this kind are accepted
     * against: the issuance configuration's for key attestations, those of
     * the built-in authorization server for wallet attestations.
     */
    walletProviderTrustLists(
        tenantId: string,
        attestationKind: AttestationKind,
    ): Promise<TrustListRef[]>;
    /**
     * Whether the credential configuration still revokes its credentials
     * with their wallet unit; false when it no longer exists.
     */
    revokesWithWalletUnit(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<boolean>;
}

/** Credentials of one session and configuration revoked with their wallet unit. */
export interface CredentialsRevokedWithWalletUnit {
    tenantId: string;
    sessionId: string;
    credentialConfigurationId: string;
    /** The status entries that were revoked, as in the credentials. */
    statusEntries: { uri: string; idx: number }[];
}

/** Tells the issuer's backend about credentials revoked with their wallet unit. */
export interface WalletUnitRevocationNotifier {
    /** Best effort: a failed delivery is logged, not thrown. */
    credentialsRevoked(event: CredentialsRevokedWithWalletUnit): Promise<void>;
}
