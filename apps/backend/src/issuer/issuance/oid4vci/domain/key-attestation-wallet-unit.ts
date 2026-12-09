import {
    statusIndexFits,
    type WalletUnitReference,
    type WalletUnitStatusEntries,
    walletUnitReference,
} from "../../../status-list/domain/wallet-unit-reference.js";
import { InvalidCredentialProof } from "./credential-proof-errors.js";

/**
 * The wallet unit a credential follows, from the status entries of its
 * accepted key attestation.
 * @throws InvalidCredentialProof when the attestation's status list index
 * cannot be recorded ({@link statusIndexFits}): it does not fit the stored
 * record, and a list with that many entries exceeds the size a status list
 * may inflate to. The proof is refused even when the attestation also names
 * an identifier list entry, unlike at the token endpoint, which keeps that
 * entry and drops only the status list one.
 */
export function keyAttestationWalletUnit(
    entry: WalletUnitStatusEntries,
    certificates: string[],
): WalletUnitReference | undefined {
    if (!statusIndexFits(entry)) {
        throw new InvalidCredentialProof(
            "Key attestation status list index is too large",
        );
    }
    return walletUnitReference(entry, certificates);
}
