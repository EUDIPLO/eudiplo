import { withCredentialConfigChange } from "../../credentials/domain/credential-config-version.js";
import {
    lacksWalletUnitSource,
    type WalletAttestationSourceSettings,
    type WalletUnitRevocationSettings,
} from "../../credentials/domain/wallet-unit-revocation-policy.js";

/** What an import changes, besides what it leaves as stored. */
interface WalletUnitSourceImportChange {
    /** Credential configurations the import writes, by ID. */
    credentialConfigs: Map<string, WalletUnitRevocationSettings>;
    deletedCredentialConfigs: Set<string>;
    /** The issuance configuration fields the import writes over the stored. */
    issuance?: WalletAttestationSourceSettings;
    issuanceDeleted: boolean;
}

/**
 * IDs of the credential configurations whose `revokeWithWalletUnit` relies on
 * a wallet attestation that the issuance configuration does not require once
 * the import is applied. Stored configurations the import does not write count
 * only when it changes the issuance configuration.
 */
export function importedWithoutWalletUnitSource(
    stored: {
        credentialConfigs: Map<string, WalletUnitRevocationSettings>;
        issuance: WalletAttestationSourceSettings | null;
    },
    change: WalletUnitSourceImportChange,
): string[] {
    const issuanceChanged = !!change.issuance || change.issuanceDeleted;
    const base = change.issuanceDeleted ? null : stored.issuance;
    const issuance = change.issuance
        ? withCredentialConfigChange(base ?? {}, change.issuance)
        : base;
    const ids = new Set([
        ...change.credentialConfigs.keys(),
        ...(issuanceChanged ? stored.credentialConfigs.keys() : []),
    ]);
    return [...ids]
        .filter((id) => !change.deletedCredentialConfigs.has(id))
        .filter((id) => {
            const before = stored.credentialConfigs.get(id);
            const written = change.credentialConfigs.get(id);
            const config = written
                ? withCredentialConfigChange(before ?? {}, written)
                : before;
            return !!config && lacksWalletUnitSource(config, issuance);
        })
        .sort((left, right) => left.localeCompare(right));
}
