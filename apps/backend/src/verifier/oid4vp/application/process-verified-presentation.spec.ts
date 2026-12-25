import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../session/domain/session-data.js";
import {
    CompletePresentationResponse,
    PresentationAlreadyConsumed,
} from "./complete-presentation-response.js";
import { ParseAuthorizationResponse } from "./parse-authorization-response.js";
import { ProcessVerifiedPresentation } from "./process-verified-presentation.js";

describe("presentation completion and publication", () => {
    const session = {
        id: "session",
        tenantId: "tenant",
        walletNonce: "state",
        redirectUri: "https://original.example",
        createdBy: "client:shop",
    } as SessionData;
    const webhook = {
        url: "https://webhook.example",
        auth: { type: "none" as const },
    };
    const input = {
        session,
        presentationConfig: {
            id: "presentation",
            dcql_query: { credentials: [{ id: "pid", format: "dc+sd-jwt" }] },
        },
        response: { vp_token: { pid: ["raw"] }, state: "state" },
        credentials: [{ id: "pid" }],
        responseCode: "code",
        webhook,
        rawPresentationPayload: { private: "raw" },
    };
    function fixture() {
        const writes: unknown[] = [];
        const update = vi.fn().mockImplementation(async (...args) => {
            writes.push(args);
            return true;
        });
        const accepted = vi.fn().mockImplementation(async () => {
            expect(update).toHaveBeenCalledOnce();
        });
        const publish = vi.fn().mockImplementation(async () => {
            expect(accepted).toHaveBeenCalledOnce();
            return { redirectUri: "https://override.example" };
        });
        const useCase = new ProcessVerifiedPresentation(
            new ParseAuthorizationResponse(),
            new CompletePresentationResponse(
                { updateIfUnconsumed: update },
                { announce: vi.fn() },
            ),
            { publish },
            { accepted },
        );
        return { useCase, update, accepted, publish, writes };
    }
    it("completes and clears keys before publishing raw payload only in memory", async () => {
        const f = fixture();
        await expect(f.useCase.execute(input)).resolves.toEqual({
            redirectUri: "https://override.example",
            publicationFailed: false,
        });
        expect(f.update).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({
                status: "completed",
                responseCode: "code",
                consumed: true,
                responseEncryptionPrivateJwk: null,
            }),
        );
        expect(JSON.stringify(f.writes)).not.toContain("private");
        expect(f.accepted).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            sessionId: "session",
            createdBy: "client:shop",
            protocol: "openid4vp",
            config: input.presentationConfig,
        });
        expect(f.publish).toHaveBeenCalledWith({
            webhook,
            session,
            status: "completed",
            outcome: {
                result: "success",
                source: "verifier",
                credentials: [{ id: "pid", verified: true }],
            },
            credentials: input.credentials,
            rawPresentationPayload: input.rawPresentationPayload,
        });
    });
    it("rejects state mismatches before persistence and publication", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute({
                ...input,
                response: { ...input.response, state: "wrong" },
            }),
        ).rejects.toMatchObject({
            name: "PresentationResponseValidationError",
        });
        expect(f.update).not.toHaveBeenCalled();
        expect(f.publish).not.toHaveBeenCalled();
    });
    it("preserves completion on delivery failure and returns its audit context", async () => {
        const f = fixture();
        const error = new Error("delivery");
        f.publish.mockRejectedValue(error);
        await expect(f.useCase.execute(input)).resolves.toEqual({
            redirectUri: session.redirectUri,
            publicationFailed: true,
            publicationError: error,
        });
        expect(f.update).toHaveBeenCalledOnce();
    });
    it("does not publish after a persistence failure", async () => {
        const f = fixture();
        f.update.mockRejectedValue(new Error("storage"));
        await expect(f.useCase.execute(input)).rejects.toThrow("storage");
        expect(f.publish).not.toHaveBeenCalled();
    });
    it("rejects an absent state when the request carried one", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute({
                ...input,
                response: { vp_token: { pid: ["raw"] } },
            }),
        ).rejects.toMatchObject({
            name: "PresentationResponseValidationError",
            message:
                "State missing: the response does not return the state of the request",
        });
        expect(f.update).not.toHaveBeenCalled();
        expect(f.publish).not.toHaveBeenCalled();
    });
    it("supports absent state over the DC API and no webhook", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute({
                ...input,
                session: { ...session, useDcApi: true } as SessionData,
                webhook: undefined,
                response: { vp_token: { pid: ["raw"] } },
            }),
        ).resolves.toEqual({
            redirectUri: session.redirectUri,
            publicationFailed: false,
        });
        expect(f.publish).not.toHaveBeenCalled();
    });
    it("does not publish when another response already completed the session", async () => {
        const publish = vi.fn();
        const accepted = vi.fn();
        const useCase = new ProcessVerifiedPresentation(
            new ParseAuthorizationResponse(),
            new CompletePresentationResponse(
                { updateIfUnconsumed: vi.fn().mockResolvedValue(false) },
                { announce: vi.fn() },
            ),
            { publish },
            { accepted },
        );

        await expect(useCase.execute(input)).rejects.toBeInstanceOf(
            PresentationAlreadyConsumed,
        );
        expect(accepted).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });
});
