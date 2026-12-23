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
    const events = {
        record: vi.fn(async () => undefined),
        recordQuietly: vi.fn(async () => undefined),
        keyedDigest: vi.fn(
            async (_tenantId: string, value: unknown) => `keyed:${value}`,
        ),
    };
    return {
        session,
        sessions,
        events,
        useCase: new CheckSubjectBinding(
            configurations,
            sessions,
            events,
            () => now,
        ),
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

    it("collects the records for a caller that stores them", async () => {
        const f = fixture(rule);
        const check = (credentialConfigurationId: string) =>
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId,
                claims: { surname: "MULLER" },
                stage: "credential_request",
                storedByCaller: true,
            });
        const membership = await check("membership");
        const second = await check("second");
        expect(f.sessions.updateForTenant).not.toHaveBeenCalled();
        expect(f.session.subjectBindings).toMatchObject({
            parallel: { outcome: "mismatch" },
            membership,
            second,
        });
    });

    it("stores and records keyed digests only", async () => {
        const f = fixture(rule);
        const record = await f.useCase.execute({
            session: f.session,
            credentialConfigurationId: "membership",
            claims: { surname: "MULLER" },
            stage: "credential_request",
        });
        // The session-salted digest is keyed with the tenant's key.
        const field = record?.fields[0];
        expect(field?.presentedDigest).toMatch(/^keyed:[A-Za-z0-9_-]{43}$/);
        expect(field?.presentedDigest).toBe(field?.sourceDigest);
        expect(f.events.keyedDigest).toHaveBeenCalledWith(
            "tenant-1",
            expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        );
        expect(f.events.record).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant-1",
            type: "subject_binding.checked",
            outcome: "success",
            sessionId: "session-1",
            reference: null,
            reason: null,
            details: {
                credentialConfigurationId: "membership",
                stage: "credential_request",
                outcome: "match",
                action: "issue",
                credentialQueryId: "pid",
                fields: [
                    {
                        presented: ["family_name"],
                        source: ["surname"],
                        result: "match",
                        presentedDigest: field?.presentedDigest,
                        sourceDigest: field?.sourceDigest,
                    },
                ],
            },
        });
        expect(JSON.stringify(f.events.record.mock.calls)).not.toMatch(
            /muller|müller/i,
        );
    });

    it("fails the check when the event cannot be recorded on the issue path", async () => {
        const f = fixture(rule);
        f.events.record.mockRejectedValueOnce(new Error("register down"));
        await expect(
            f.useCase.execute({
                session: f.session,
                credentialConfigurationId: "membership",
                claims: { surname: "MULLER" },
                stage: "credential_request",
            }),
        ).rejects.toThrow("register down");
    });

    it("records a deferred incomplete check as a failure with the missing paths", async () => {
        const f = fixture({ ...rule, onIncomplete: "defer" });
        await f.useCase.execute({
            session: f.session,
            credentialConfigurationId: "membership",
            claims: {},
            stage: "deferred_completion",
        });
        expect(f.events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                outcome: "failure",
                reason: "Subject binding incomplete: surname (missing_source)",
                details: expect.objectContaining({
                    outcome: "incomplete",
                    fields: [expect.objectContaining({ sourceDigest: null })],
                }),
            }),
        );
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
        // On the failure path, a register error must not hide the refusal.
        expect(f.events.record).not.toHaveBeenCalled();
        expect(f.events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "subject_binding.checked",
                outcome: "failure",
            }),
        );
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
