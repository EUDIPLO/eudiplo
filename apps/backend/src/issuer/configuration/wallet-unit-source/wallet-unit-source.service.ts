import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import {
    builtInServerRequiresWalletAttestation,
    lacksWalletUnitSource,
    reliesOnWalletAttestation,
    WALLET_UNIT_SOURCE_REMEDY,
    type WalletAttestationSourceSettings,
    type WalletUnitRevocationSettings,
} from "../credentials/domain/wallet-unit-revocation-policy.js";
import {
    WALLET_UNIT_SOURCE_SETTINGS,
    type WalletUnitSourceSettings,
} from "./ports/wallet-unit-source-settings.js";

/**
 * Keeps `revokeWithWalletUnit` from having no effect: some required
 * attestation must name the wallet unit of a credential. It is set in the
 * credential configuration or in the issuance configuration, so a change is
 * refused on whichever side takes the last one away. Configurations stored
 * without one (by an import, which only warns) can still be changed otherwise.
 */
@Injectable()
export class WalletUnitSourceService {
    constructor(
        @Inject(WALLET_UNIT_SOURCE_SETTINGS)
        private readonly settings: WalletUnitSourceSettings,
    ) {}

    /**
     * Refuses a credential configuration that starts to rely on a wallet
     * attestation the issuance configuration does not require (HTTP 400).
     * @param previous - The stored configuration, when this is an update.
     */
    async assertCredentialConfigHasSource(
        tenantId: string,
        next: WalletUnitRevocationSettings,
        previous?: WalletUnitRevocationSettings,
    ): Promise<void> {
        if (!reliesOnWalletAttestation(next)) return;
        if (previous && reliesOnWalletAttestation(previous)) return;
        const issuance = await this.settings.issuanceConfig(tenantId);
        if (lacksWalletUnitSource(next, issuance)) {
            throw new BadRequestException(
                `revokeWithWalletUnit needs an attestation that names the wallet unit: ${WALLET_UNIT_SOURCE_REMEDY}.`,
            );
        }
    }

    /**
     * Refuses an issuance configuration that stops requiring the wallet
     * attestation that credential configurations rely on (HTTP 400).
     */
    async assertIssuanceConfigKeepsSource(
        tenantId: string,
        next: WalletAttestationSourceSettings,
        previous: WalletAttestationSourceSettings,
    ): Promise<void> {
        if (
            !builtInServerRequiresWalletAttestation(previous) ||
            builtInServerRequiresWalletAttestation(next)
        ) {
            return;
        }
        const relying =
            await this.settings.relyingOnWalletAttestation(tenantId);
        if (relying.length > 0) {
            throw new BadRequestException(
                `The enabled built-in authorization server must require a wallet attestation: credential configurations ${relying.map((id) => JSON.stringify(id)).join(", ")} have revokeWithWalletUnit without config.keyAttestationsRequired. Set config.keyAttestationsRequired there or turn revokeWithWalletUnit off first.`,
            );
        }
    }
}
