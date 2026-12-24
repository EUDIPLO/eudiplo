import { configuredReason } from "../../../../event-register/domain/event-reasons.js";
import type { EventRecorder } from "../../../../event-register/ports/event-recorder.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type {
    SubjectBindingFieldRecord,
    SubjectBindingRecord,
    SubjectBindingStage,
} from "../../../../session/domain/subject-binding-record.js";
import {
    assertSourceSession,
    evaluateSubjectBinding,
    SubjectBindingRejected,
    subjectBindingReason,
} from "../domain/subject-binding.js";
import type { CredentialConfigurationRepository } from "../ports/credential-configuration.repository.js";

export interface CheckSubjectBindingInput {
    session: SessionData;
    credentialConfigurationId: string;
    /** Claims about to be issued; undefined when no source supplied any. */
    claims: Record<string, unknown> | undefined;
    stage: SubjectBindingStage;
    /**
     * The answer of a source that has to name the session (an attribute
     * provider, an offer webhook, a deferred completion): the session ID it
     * carried, possibly undefined. Absent for claims of the offer itself.
     */
    sourceAnswer?: { session: string | undefined };
    /**
     * Only sets the record on `session`, for a caller that stores it with its
     * own update of the session.
     */
    storedByCaller?: boolean;
}

/**
 * Checks the subject-binding rule of a credential configuration and records
 * the outcome on the session.
 */
export class CheckSubjectBinding {
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly sessions: Pick<
            SessionStore,
            "getForTenant" | "updateForTenant"
        >,
        private readonly events: EventRecorder,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    /**
     * @returns the recorded check, or undefined when the configuration has no
     * rule. Its `action` is `issue` or `defer`.
     * @throws SubjectBindingSessionMismatch when the source answer does not
     * carry this session's ID
     * @throws SubjectBindingRejected when the configured action is `reject`
     */
    async execute(
        input: CheckSubjectBindingInput,
    ): Promise<SubjectBindingRecord | undefined> {
        const { session, credentialConfigurationId } = input;
        const configuration = await this.configurations.findForTenant(
            session.tenantId,
            credentialConfigurationId,
        );
        const rule = configuration?.subjectBinding;
        if (!rule) return undefined;

        if (input.sourceAnswer)
            assertSourceSession(session.id, input.sourceAnswer.session, true);

        const evaluated = evaluateSubjectBinding({
            rule,
            presented: session.credentials,
            claims: input.claims,
            sessionId: session.id,
            credentialConfigurationId,
            stage: input.stage,
            now: this.clock(),
        });
        const record = await keyedSubjectBindingRecord(
            this.events,
            session.tenantId,
            evaluated,
        );
        // Re-read right before the write, so that a parallel request for
        // another configuration of the session usually keeps its record. This
        // narrows the lost-update window between read and write; it does not
        // close it.
        const current = await this.sessions.getForTenant(
            session.tenantId,
            session.id,
        );
        const subjectBindings = {
            ...current.subjectBindings,
            // Those of earlier checks are not stored yet.
            ...(input.storedByCaller ? session.subjectBindings : {}),
            [credentialConfigurationId]: record,
        };
        if (!input.storedByCaller)
            await this.sessions.updateForTenant(session.tenantId, session.id, {
                subjectBindings,
            });
        session.subjectBindings = subjectBindings;

        // A refused issuance must not be hidden by a register error; an
        // issued or deferred one goes on only with its evidence.
        const event = subjectBindingCheckedEvent(session, record);
        if (record.action === "reject") {
            await this.events.recordQuietly(event);
            throw new SubjectBindingRejected(record);
        }
        await this.events.record(event);
        return record;
    }
}

/**
 * The record with keyed digests (`EventRecorder.keyedDigest`) in place of
 * the evaluated ones, which are salted only with the session ID that every
 * session reader and the event register know, so that short values cannot
 * be found by trying candidates.
 */
export async function keyedSubjectBindingRecord(
    events: Pick<EventRecorder, "keyedDigest">,
    tenantId: string,
    record: SubjectBindingRecord,
): Promise<SubjectBindingRecord> {
    const key = (digest: string | undefined) =>
        digest === undefined ? undefined : events.keyedDigest(tenantId, digest);
    const fields = await Promise.all(
        record.fields.map(async (field) => {
            const { presentedDigest, sourceDigest, ...rest } = field;
            const keyed: SubjectBindingFieldRecord = { ...rest };
            const presented = await key(presentedDigest);
            const source = await key(sourceDigest);
            if (presented !== undefined) keyed.presentedDigest = presented;
            if (source !== undefined) keyed.sourceDigest = source;
            return keyed;
        }),
    );
    return { ...record, fields };
}

/**
 * The `subject_binding.checked` event, with the record's keyed digests.
 * @param authenticSourceId - the authentic source whose holder binding was
 * checked (stage `authentic_source`)
 */
export function subjectBindingCheckedEvent(
    session: Pick<SessionData, "tenantId" | "id" | "reference">,
    record: SubjectBindingRecord,
    authenticSourceId?: string,
) {
    const fields = record.fields.map((field) => ({
        presented: field.presented,
        source: field.source,
        result: field.result,
        presentedDigest: field.presentedDigest ?? null,
        sourceDigest: field.sourceDigest ?? null,
    }));
    return {
        tenantId: session.tenantId,
        type: "subject_binding.checked" as const,
        outcome:
            record.outcome === "match"
                ? ("success" as const)
                : ("failure" as const),
        sessionId: session.id,
        reference: session.reference ?? null,
        reason:
            record.outcome === "match"
                ? null
                : configuredReason(subjectBindingReason(record)),
        details: {
            credentialConfigurationId: record.credentialConfigurationId,
            stage: record.stage,
            outcome: record.outcome,
            action: record.action,
            credentialQueryId: record.credentialQueryId ?? null,
            ...(authenticSourceId ? { authenticSourceId } : {}),
            fields,
        },
    };
}
