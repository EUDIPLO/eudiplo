import type { Jwk } from "@owf/jose";
import { configuredReason } from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type {
    RevocationCheckMode,
    TrustListRef,
} from "../../../../trust/types.js";
import {
    assertMaintenancePeriodOpen,
    maintenancePeriodEnd,
} from "../../../configuration/credentials/domain/maintenance-period.js";
import { assertWalletUnitKnown } from "../../../configuration/credentials/domain/wallet-unit-revocation-policy.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import { InvalidCredentialProof } from "../domain/credential-proof-errors.js";
import {
    assertKeyAttestationRequirements,
    type KeyAttestationRequirements,
    type VerifiedCredentialProof,
} from "../domain/key-attestation-requirements.js";
import type { CredentialProofVerifier } from "../ports/credential-proof-verifier.js";
import type { IssueCredentialsForKeys } from "./issue-credentials-for-keys.js";
import type { ResolvedCredentialProofs } from "./resolve-credential-proofs.js";

/** The keys of one verified proof; none for a request without proofs. */
interface VerifiedProof {
    holderKeys?: Jwk[];
    walletUnit?: WalletUnitReference;
}

export interface IssueCredentialsFromProofsCommand {
    /**
     * The key proofs of the request, or undefined for a configuration that
     * needs none (`requiresKeyProof`): then one credential bound to no key is
     * issued and nothing is verified.
     */
    proofs?: ResolvedCredentialProofs;
    session: SessionData;
    credentialConfigurationId: string;
    claims?: Record<string, unknown>;
    /** End of validity the source of the claims gave, if any. */
    validUntil?: Date;
    issuanceSetId: string;
    batchSize?: number;
    trustLists: TrustListRef[];
    /** How the status list of a key attestation is checked. */
    keyAttestationStatusCheckMode: RevocationCheckMode;
    /** Key attestation requirements of the credential configuration. */
    keyAttestationsRequired?: KeyAttestationRequirements;
    /**
     * Whether the credentials follow their wallet unit, so that the
     * status maintenance period of its attestations bounds them.
     */
    revokeWithWalletUnit?: boolean;
    /**
     * Receives the status entries of the signed credentials. The caller
     * releases them when it does not deliver the credentials, also when this
     * use case fails after some of them were signed.
     */
    issuedStatusEntries?: IssuedStatusEntry[];
    onIssued: (credentialSize: number) => void;
}

export class IssueCredentialsFromProofs {
    constructor(
        private readonly verifier: CredentialProofVerifier,
        private readonly issue: Pick<IssueCredentialsForKeys, "execute">,
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}
    async execute(
        command: IssueCredentialsFromProofsCommand,
    ): Promise<{ credential: string }[]> {
        if (!command.proofs) {
            this.assertRevocable(command, undefined);
            return this.issueAll(command, [{}]);
        }
        const { values: proofs, proofType } = command.proofs;
        const verifier = await this.verifier.prepare(
            command.session.tenantId,
            command.trustLists,
            command.keyAttestationStatusCheckMode,
        );
        // Verify every proof before issuing, so an invalid proof in a batch
        // does not leave credentials issued for the proofs before it.
        const verifiedProofs: VerifiedProof[] = [];
        for (const proof of proofs) {
            const verified = await verifier.verify(proof, proofType);
            const holderKeys = verified.holderKeys;
            if (proofType === "attestation") {
                if (!Array.isArray(holderKeys) || holderKeys.length === 0)
                    throw new InvalidCredentialProof(
                        "Attestation proof does not contain any attested keys",
                    );
                if (holderKeys.length > Math.max(command.batchSize ?? 1, 1))
                    throw new InvalidCredentialProof(
                        "Attestation proof contains more attested keys than the supported batch size",
                    );
            }
            await this.checkKeyAttestation(command, verified);
            this.assertRevocable(command, verified.keyAttestation?.walletUnit);
            verifiedProofs.push({
                holderKeys,
                walletUnit: verified.keyAttestation?.walletUnit,
            });
        }
        return this.issueAll(command, verifiedProofs);
    }

    /**
     * Apply the configuration's key attestation requirements and record the
     * outcome when the proof carried a key attestation or one was required.
     */
    private async checkKeyAttestation(
        command: IssueCredentialsFromProofsCommand,
        verified: VerifiedCredentialProof,
    ): Promise<void> {
        const attestation = verified.keyAttestation;
        const event = {
            tenantId: command.session.tenantId,
            sessionId: command.session.id,
            reference: command.session.reference ?? null,
            type: "key_attestation.checked" as const,
        };
        const details = {
            credentialConfigurationId: command.credentialConfigurationId,
            present: Boolean(attestation),
            keyStorage: attestation?.keyStorage ?? null,
            userAuthentication: attestation?.userAuthentication ?? null,
            attestedKeys: attestation?.attestedKeys.length ?? 0,
        };
        try {
            assertKeyAttestationRequirements(
                command.keyAttestationsRequired,
                verified,
            );
        } catch (error) {
            await this.events.recordQuietly({
                ...event,
                outcome: "failure",
                // Names the accepted values of the configuration only.
                reason: configuredReason((error as Error).message),
                details,
            });
            throw error;
        }
        if (attestation) await this.events.record({ ...event, details });
    }

    /**
     * Refuses the request before anything is issued: a credential that
     * follows its wallet unit needs an attestation to follow, and a status
     * maintenance period that has ended leaves it no validity.
     */
    private assertRevocable(
        command: Pick<
            IssueCredentialsFromProofsCommand,
            "revokeWithWalletUnit" | "keyAttestationsRequired" | "session"
        >,
        walletUnit: WalletUnitReference | undefined,
    ): void {
        assertWalletUnitKnown(
            command,
            walletUnit,
            command.session.walletInstanceStatus,
        );
        const bound = maintenancePeriodEnd(
            command.revokeWithWalletUnit,
            walletUnit,
            command.session.walletInstanceStatus,
        );
        if (bound) assertMaintenancePeriodOpen(bound);
    }

    private async issueAll(
        command: Pick<
            IssueCredentialsFromProofsCommand,
            | "credentialConfigurationId"
            | "session"
            | "claims"
            | "validUntil"
            | "issuanceSetId"
            | "onIssued"
            | "issuedStatusEntries"
        >,
        verifiedProofs: VerifiedProof[],
    ): Promise<{ credential: string }[]> {
        const result: { credential: string }[] = [];
        // A batch is delivered whole or not at all: when a later credential
        // fails, the ones signed before it are discarded; the caller releases
        // their status entries.
        for (const { holderKeys, walletUnit } of verifiedProofs) {
            const credentials = await this.issue.execute({
                credentialConfigurationId: command.credentialConfigurationId,
                holderKeys,
                session: command.session,
                claims: command.claims,
                validUntil: command.validUntil,
                issuanceSetId: command.issuanceSetId,
                walletUnit,
                issuedStatusEntries: command.issuedStatusEntries,
            });
            for (const credential of credentials) result.push({ credential });
        }
        for (const { credential } of result)
            command.onIssued(credential.length);
        return result;
    }
}
