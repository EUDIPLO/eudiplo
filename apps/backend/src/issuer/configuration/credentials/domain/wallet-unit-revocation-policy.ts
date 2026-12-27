/** The configuration fields that revocation with the wallet unit depends on. */
export interface WalletUnitRevocationSettings {
    revokeWithWalletUnit?: boolean | null;
    statusManagement?: boolean | null;
    config?: { keyAttestationsRequired?: object | null } | null;
}

/** The issuance settings that decide whether a wallet attestation is followed. */
export interface WalletAttestationSourceSettings {
    walletAttestationRequired?: boolean | null;
    authorizationServers?:
        | readonly {
              type?: string;
              enabled?: boolean | null;
              walletAttestationRequired?: boolean | null;
          }[]
        | null;
}

const REVOKE_WITH_WALLET_UNIT_REQUIRES_STATUS_MANAGEMENT =
    "statusManagement must be enabled when revokeWithWalletUnit is enabled.";

/**
 * Why revocation with the wallet unit cannot be enforced, as path and
 * message; empty when it is off or can be enforced. Revoking a credential
 * needs its status list entry. Whether an attestation names the wallet unit
 * also depends on the issuance configuration: {@link lacksWalletUnitSource}.
 */
export function walletUnitRevocationProblems(
    settings: WalletUnitRevocationSettings,
): { path: (string | number)[]; message: string }[] {
    if (settings.revokeWithWalletUnit !== true || settings.statusManagement) {
        return [];
    }
    return [
        {
            path: ["statusManagement"],
            message: REVOKE_WITH_WALLET_UNIT_REQUIRES_STATUS_MANAGEMENT,
        },
    ];
}

/**
 * Whether revocation with the wallet unit relies on the wallet attestation
 * alone, because no key attestation is required.
 */
export function reliesOnWalletAttestation(
    settings: WalletUnitRevocationSettings,
): boolean {
    return (
        settings.revokeWithWalletUnit === true &&
        !settings.config?.keyAttestationsRequired
    );
}

/**
 * Whether the enabled built-in authorization server requires a wallet
 * attestation. Only its token endpoint records the attestation for
 * revocation; those of the other authorization servers are not followed.
 * Resolves the setting as `resolveWalletAttestationPolicy` does for that
 * endpoint: the server's value, else the issuance default.
 */
export function builtInServerRequiresWalletAttestation(
    issuance: WalletAttestationSourceSettings | null | undefined,
): boolean {
    return (issuance?.authorizationServers ?? []).some(
        (server) =>
            server.type === "built-in" &&
            server.enabled !== false &&
            (server.walletAttestationRequired ??
                issuance?.walletAttestationRequired) === true,
    );
}

/**
 * Whether `revokeWithWalletUnit` is on although neither a key attestation nor
 * a wallet attestation at the built-in authorization server is required, so
 * nothing ensures that a credential's wallet unit is known.
 */
export function lacksWalletUnitSource(
    settings: WalletUnitRevocationSettings,
    issuance: WalletAttestationSourceSettings | null | undefined,
): boolean {
    return (
        reliesOnWalletAttestation(settings) &&
        !builtInServerRequiresWalletAttestation(issuance)
    );
}

/** What to change when {@link lacksWalletUnitSource} holds. */
export const WALLET_UNIT_SOURCE_REMEDY =
    "set config.keyAttestationsRequired, or walletAttestationRequired for the enabled built-in authorization server in the issuance configuration";

/**
 * A credential that relies on the wallet attestation alone has none to
 * follow, so it could never be revoked with its wallet unit.
 */
export class WalletUnitUnknown extends Error {
    constructor() {
        super(
            "The credential is revoked with its wallet unit, but no accepted wallet attestation or key attestation names a status to follow",
        );
        this.name = "WalletUnitUnknown";
    }
}

/**
 * Refuses a credential with `revokeWithWalletUnit` that has no attestation
 * to follow, unless its configuration requires a key attestation. Reached
 * when the token comes from an authorization server whose wallet attestation
 * is not followed, or when the attestation names no status. With a required
 * key attestation, `walletAttestationStatusCheckMode` decides whether one
 * without status is accepted.
 *
 * @throws WalletUnitUnknown
 */
export function assertWalletUnitKnown(
    settings: {
        revokeWithWalletUnit?: boolean;
        keyAttestationsRequired?: object;
    },
    keyAttestation: object | null | undefined,
    walletAttestation: object | null | undefined,
): void {
    if (
        settings.revokeWithWalletUnit &&
        !settings.keyAttestationsRequired &&
        !keyAttestation &&
        !walletAttestation
    )
        throw new WalletUnitUnknown();
}
