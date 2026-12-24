import { digestOf } from "../../../../event-register/domain/digest.js";
import { EVENT_REASONS } from "../../../../event-register/domain/event-reasons.js";
import type { EventRecorder } from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { AppliedIssuancePolicy } from "../domain/credential-issuer-format.js";
import type { CredentialLifetime } from "../domain/credential-lifetime.js";

export interface CredentialSigningEvidence {
    session: Pick<SessionData, "id" | "tenantId" | "reference">;
    credentialConfigurationId: string;
    format: string;
    /** The credential configuration as applied; only its digest is recorded. */
    configuration: unknown;
    /** Version of the credential configuration as applied. */
    configurationVersion?: number;
    /** The issuance policy the credential is issued under, if any. */
    issuancePolicy?: AppliedIssuancePolicy;
    /**
     * The lifetime the credential is issued with, before rounding and the
     * caps of the maintenance period and the signing certificate.
     */
    lifetime?: CredentialLifetime;
    /** End of validity the claim source gave, one of the caps. */
    sourceValidUntil?: Date;
    /** What the issuer signs, before signing; only its digest is recorded. */
    payload: unknown;
    statusList?: { uri: string; index: number };
    keyChainId: string;
    kmsProvider?: string;
    algorithm: string;
}

/**
 * Sign a credential with its evidence in the event register: the digests of
 * the payload and the configuration before signing (`credential.prepared`),
 * then the signing call's outcome (`credential.signed`). A failed record of
 * the evidence before signing stops the issuance; a failed signature is
 * recorded and rethrown.
 */
export async function signWithEvidence(
    events: EventRecorder,
    evidence: CredentialSigningEvidence,
    sign: () => Promise<string>,
): Promise<string> {
    const subject = {
        tenantId: evidence.session.tenantId,
        sessionId: evidence.session.id,
        reference: evidence.session.reference ?? null,
    };
    const common = {
        credentialConfigurationId: evidence.credentialConfigurationId,
        format: evidence.format,
    };
    await events.record({
        ...subject,
        type: "credential.prepared",
        details: {
            ...common,
            payloadDigest: await events.keyedDigest(
                evidence.session.tenantId,
                evidence.payload,
            ),
            configurationDigest: digestOf(evidence.configuration),
            ...(evidence.configurationVersion !== undefined
                ? { configurationVersion: evidence.configurationVersion }
                : {}),
            statusList: evidence.statusList ?? null,
            lifetimeSeconds: evidence.lifetime?.seconds ?? null,
            lifetimeSource: evidence.lifetime?.source ?? null,
            sourceValidUntil: evidence.sourceValidUntil?.toISOString() ?? null,
            ...(evidence.issuancePolicy
                ? { issuancePolicy: evidence.issuancePolicy }
                : {}),
        },
    });
    const signing = {
        ...common,
        keyChainId: evidence.keyChainId,
        kmsProvider: evidence.kmsProvider ?? null,
        algorithm: evidence.algorithm,
    };
    let credential: string;
    try {
        credential = await sign();
    } catch (error) {
        await events.recordQuietly({
            ...subject,
            type: "credential.signed",
            outcome: "failure",
            reason: EVENT_REASONS.signingFailed,
            details: signing,
        });
        throw error;
    }
    await events.recordQuietly({
        ...subject,
        type: "credential.signed",
        details: { ...signing, credentialDigest: digestOf(credential) },
    });
    return credential;
}
