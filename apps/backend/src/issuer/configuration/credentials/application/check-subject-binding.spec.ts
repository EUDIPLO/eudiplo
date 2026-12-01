import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { CredentialConfiguration } from "../domain/credential-configuration.js";
import {
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
} from "../domain/subject-binding.js";
import { CheckSubjectBinding } from "./check-subject-binding.js";

const now = new Date("2026-12-01T10:00:00.000Z");

function fixture(subjectBinding: CredentialConfiguration["subjectBinding"]) {
    const session = {
        id: "session-1",
        tenantId: "tenant-1",
        credentials: [{ id: "pid", values: [{ family_name: "Müller" }] }],
        subjectBindings: { other: { outcome: "match" } },
    } as unknown as SessionData;
    const configurations = {
        findForTenant: vi.fn(
            async () =>
                ({
                    id: "membership",
                    subjectBinding,
                }) as CredentialConfiguration,
        ),
    };
    // A parallel request stored a record for another configuration since
    // this request loaded the session.
    const stored = {
        ...session,
        subjectBindings: {
            other: { outcome: "match" },
            parallel: { outcome: "mismatch" },
        },
    } as unknown as SessionData;
    const sessions = {
        getForTenant: vi.fn(async () => stored),
        updateForTenant: vi.fn(async () => 1),
    };
    return {
        session,
        sessions,
        useCase: new CheckSubjectBinding(configurations, sessions, () => now),
    };
}

const rule = {
    fields: [
        {
            presented: ["family_name"],
            source: ["surname"],
            normalize: ["case" as const, "diacritics" as const],
        },
    ],
    onMismatch: "defer" as const,
};

describe("CheckSubjectBinding", () => {
    it("does nothing without a rule", async () => {
        const f = fixture(null);
        await expect(
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId: "membership",
                claims: {},
                stage: "credential_request",
                sourceAnswer: { session: undefined },
            }),
        ).resolves.toBeUndefined();
        expect(f.sessions.updateForTenant).not.toHaveBeenCalled();
    });

    it("records the outcome next to the records stored for other configurations", async () => {
        const f = fixture(rule);
        const record = await f.useCase.execute({
            session: f.session,
            credentialConfigurationId: "membership",
            claims: { surname: "MULLER" },
            stage: "credential_request",
            sourceAnswer: { session: "session-1" },
        });

        expect(record).toMatchObject({ outcome: "match", action: "issue" });
        expect(f.sessions.updateForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "session-1",
            {
                subjectBindings: {
                    other: { outcome: "match" },
                    parallel: { outcome: "mismatch" },
                    membership: record,
                },
            },
        );
        expect(f.session.subjectBindings?.membership).toBe(record);
    });

    it("returns a deferring outcome after recording it", async () => {
        const f = fixture(rule);
        const record = await f.useCase.execute({
            session: f.session,
            credentialConfigurationId: "membership",
            claims: { surname: "Meier" },
            stage: "credential_request",
        });
        expect(record).toMatchObject({ outcome: "mismatch", action: "defer" });
    });

    it("records a rejecting outcome before refusing", async () => {
        const f = fixture({ ...rule, onMismatch: "reject" });
        await expect(
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId: "membership",
                claims: { surname: "Meier" },
                stage: "credential_request",
            }),
        ).rejects.toBeInstanceOf(SubjectBindingRejected);
        expect(f.sessions.updateForTenant).toHaveBeenCalledOnce();
    });

    it("requires a source answer to carry the session ID", async () => {
        const f = fixture(rule);
        await expect(
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId: "membership",
                claims: { surname: "Muller" },
                stage: "credential_request",
                sourceAnswer: { session: undefined },
            }),
        ).rejects.toBeInstanceOf(SubjectBindingSessionMismatch);
        expect(f.sessions.updateForTenant).not.toHaveBeenCalled();
    });

    it("refuses a source answer for another session", async () => {
        const f = fixture(rule);
        await expect(
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId: "membership",
                claims: { surname: "Muller" },
                stage: "credential_request",
                sourceAnswer: { session: "session-2" },
            }),
        ).rejects.toBeInstanceOf(SubjectBindingSessionMismatch);
    });
});
