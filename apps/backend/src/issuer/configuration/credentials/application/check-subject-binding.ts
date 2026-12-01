import type { SessionStore } from "../../../../session/application/session-store.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type {
    SubjectBindingRecord,
    SubjectBindingStage,
} from "../../../../session/domain/subject-binding-record.js";
import {
    assertSourceSession,
    evaluateSubjectBinding,
    SubjectBindingRejected,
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

        const record = evaluateSubjectBinding({
            rule,
            presented: session.credentials,
            claims: input.claims,
            sessionId: session.id,
            credentialConfigurationId,
            stage: input.stage,
            now: this.clock(),
        });
        // Re-read right before the write, so that a parallel request for
        // another configuration of the session keeps its record.
        const current = await this.sessions.getForTenant(
            session.tenantId,
            session.id,
        );
        const subjectBindings = {
            ...(current.subjectBindings ?? {}),
            [credentialConfigurationId]: record,
        };
        await this.sessions.updateForTenant(session.tenantId, session.id, {
            subjectBindings,
        });
        session.subjectBindings = subjectBindings;

        if (record.action === "reject")
            throw new SubjectBindingRejected(record);
        return record;
    }
}
