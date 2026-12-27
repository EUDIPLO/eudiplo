import type { WalletAttestationSourceSettings } from "../../credentials/domain/wallet-unit-revocation-policy.js";

export const WALLET_UNIT_SOURCE_SETTINGS = Symbol(
    "WALLET_UNIT_SOURCE_SETTINGS",
);

/** Reads the stored settings that decide which wallet units are followed. */
export interface WalletUnitSourceSettings {
    /** The tenant's issuance configuration, null when it has none. */
    issuanceConfig(
        tenantId: string,
    ): Promise<WalletAttestationSourceSettings | null>;
    /**
     * IDs of the credential configurations whose revocation with the wallet
     * unit relies on the wallet attestation alone.
     */
    relyingOnWalletAttestation(tenantId: string): Promise<string[]>;
}
