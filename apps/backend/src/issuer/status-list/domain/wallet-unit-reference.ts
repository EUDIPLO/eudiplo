/**
 * Largest `status_list.idx` of a wallet unit that can be stored (int4). A
 * larger index lies outside any status list EUDIPLO reads (a list inflates
 * to at most 16 MiB).
 */
export const MAX_WALLET_UNIT_STATUS_INDEX = 2_147_483_647;

/** The status entries of an accepted wallet or key attestation. */
export interface WalletUnitStatusEntries {
    statusList?: { uri: string; idx: number };
    identifierList?: { uri: string; id: Uint8Array };
    maintainedUntil?: number;
}

/**
 * Whether the attestation's status list entry, if it names one, can be
 * recorded: its index is at most {@link MAX_WALLET_UNIT_STATUS_INDEX}. A
 * larger index lies outside any status list EUDIPLO reads. It is reachable
 * only when the status check is disabled; the check rejects an index outside
 * the list.
 */
export function statusIndexFits(entries: WalletUnitStatusEntries): boolean {
    return (
        entries.statusList === undefined ||
        entries.statusList.idx <= MAX_WALLET_UNIT_STATUS_INDEX
    );
}

/**
 * The entries without a status list entry that cannot be recorded (see
 * {@link statusIndexFits}); an identifier list entry of the same attestation
 * is kept.
 */
export function withoutUnfitStatusList<T extends WalletUnitStatusEntries>(
    entries: T,
): T {
    if (statusIndexFits(entries)) return entries;
    const { statusList: _statusList, ...rest } = entries;
    return rest as T;
}

/** The `identifier_list` entry of a wallet unit attestation. */
interface WalletUnitIdentifierListEntry {
    /** `identifier_list.uri` the attestation names. */
    uri: string;
    /**
     * `identifier_list.id` the attestation names: the identifier the
     * provider lists once it revokes the attestation, base64url without
     * padding.
     */
    id: string;
}

/**
 * A wallet unit attestation a credential was bound to: the key attestation
 * of its proof (OpenID4VCI 1.0, Appendix D.1) or the wallet attestation of
 * its access token (Appendix E), whose status says whether the wallet
 * provider revoked the wallet unit (TS3 1.5: the wallet instance or its key
 * storage). Kept with the credential's status entry so that the credential
 * can be revoked when the wallet unit is.
 *
 * The attestation names its status in a Token Status List entry
 * (`statusUri` and `statusIdx`), an identifier list entry
 * (`identifierList`, ETSI TS 119 472-1 EAA-6.2.10.1-14), or both; the
 * credential is revoked once either says the wallet unit is revoked.
 */
export interface WalletUnitReference {
    /**
     * `status_list.uri` the attestation names (`key_storage_status.status`
     * or `client_status.status`, else `status`). Set together with
     * `statusIdx`; absent when the attestation names only an identifier
     * list.
     */
    statusUri?: string;
    /** `status_list.idx` the attestation names, from the same claim. */
    statusIdx?: number;
    /**
     * `identifier_list` entry the attestation names, from the same claims;
     * absent when it names only a status list.
     */
    identifierList?: WalletUnitIdentifierListEntry;
    /**
     * `x5c` of the attestation, leaf first, to match its provider in the
     * wallet-provider trust lists and check who signed its status list or
     * identifier list.
     */
    certificates: string[];
    /**
     * End of the provider's status maintenance period, epoch seconds
     * (`key_storage_status.exp` or `client_status.exp`, TS3 1.5 section
     * 2.4.1), when the attestation has one. Credentials that follow the
     * attestation expire before it.
     */
    maintainedUntil?: number;
}

/**
 * The entries of an accepted wallet or key attestation as a
 * {@link WalletUnitReference} keeps them, with its `x5c`; undefined when it
 * names neither a status list nor an identifier list entry. The identifier
 * is kept as base64url, the way the attestation names it. The caller
 * handles a status list index above {@link MAX_WALLET_UNIT_STATUS_INDEX}
 * first, see {@link statusIndexFits} and {@link withoutUnfitStatusList}.
 */
export function walletUnitReference(
    entries: WalletUnitStatusEntries,
    certificates: string[],
): WalletUnitReference | undefined {
    const { statusList, identifierList, maintainedUntil } = entries;
    if (!statusList && !identifierList) return undefined;
    return {
        ...(statusList && {
            statusUri: statusList.uri,
            statusIdx: statusList.idx,
        }),
        ...(identifierList && {
            identifierList: {
                uri: identifierList.uri,
                id: Buffer.from(identifierList.id).toString("base64url"),
            },
        }),
        certificates,
        ...(maintainedUntil !== undefined && { maintainedUntil }),
    };
}
