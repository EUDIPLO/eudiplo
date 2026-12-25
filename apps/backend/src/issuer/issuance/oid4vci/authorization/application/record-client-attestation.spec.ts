import { type JWTPayload, UnsecuredJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
    offerOfPushedRequest,
    verifyRecordedClientAttestation,
} from "./record-client-attestation.js";

function setup(
    options: {
        attestationJwt?: string;
        replay?: Parameters<
            typeof verifyRecordedClientAttestation
        >[0]["replay"];
        verify?: () => Promise<unknown>;
        findSubject?: () => Promise<{ id: string } | undefined>;
    } = {},
) {
    const events = {
        record: vi.fn(),
        recordQuietly: vi.fn().mockResolvedValue(undefined),
        keyedDigest: vi.fn(),
    };
    const check = () =>
        verifyRecordedClientAttestation({
            events,
            tenantId: "tenant-1",
            endpoint: "token",
            authorizationServer: "chained",
            attestationJwt: "attestation",
            verify: async () => undefined,
            findSubject: async () => ({ id: "session-1" }),
            context: "tenant tenant-1",
            replay: {
                registry: { register: async () => true },
                attestation: undefined,
            },
            ...options,
        });
    return { events, check };
}

describe("verifyRecordedClientAttestation", () => {
    it("records an accepted attestation once its session is known", async () => {
        const { events, check } = setup();
        const record = await check();
        expect(events.recordQuietly).not.toHaveBeenCalled();

        await record({ id: "session-1", reference: "case-1" });

        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "session-1",
                reference: "case-1",
                type: "wallet_attestation.checked",
                details: expect.objectContaining({
                    endpoint: "token",
                    authorizationServer: "chained",
                    walletInstanceStatus: false,
                }),
            }),
        );
    });

    it("records nothing for a request without attestation", async () => {
        const { events, check } = setup({ attestationJwt: undefined });
        await (await check())({ id: "session-1" });
        expect(events.recordQuietly).not.toHaveBeenCalled();
    });

    const refused = () =>
        Promise.reject(
            new Error("Wallet attestation verification failed", {
                cause: new Error("https://list did not load"),
            }),
        );

    it("records a refusal, with the check's message and cause as diagnosis only", async () => {
        const { events, check } = setup({ verify: refused });

        await expect(check()).rejects.toMatchObject({ code: "invalid_client" });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "session-1",
                outcome: "failure",
                reason: "The wallet attestation was refused",
                diagnosis:
                    "Wallet attestation verification failed: https://list did not load",
            }),
        );
    });

    it("names the unverified issuer of a refusal in the diagnosis only", async () => {
        const { events, check } = setup({
            verify: refused,
            attestationJwt: new UnsecuredJWT({
                iss: "https://claimed.example",
            }).encode(),
        });

        await expect(check()).rejects.toMatchObject({ code: "invalid_client" });
        const [{ diagnosis, ...stored }] = events.recordQuietly.mock.calls[0];
        expect(stored.details.walletProvider).toBeNull();
        expect(JSON.stringify(stored)).not.toContain("claimed.example");
        expect(diagnosis).toContain("https://claimed.example");
    });

    it("names the issuer of an accepted attestation", async () => {
        const { events, check } = setup({
            attestationJwt: new UnsecuredJWT({ iss: "https://wp" }).encode(),
        });
        await (await check())({ id: "session-1" });
        expect(events.recordQuietly.mock.calls[0][0].details).toMatchObject({
            walletProvider: "https://wp",
        });
    });

    it("records a proof of possession that was used before", async () => {
        const jwt = (claims: JWTPayload) => new UnsecuredJWT(claims).encode();
        const { events, check } = setup({
            replay: {
                registry: { register: async () => false },
                attestation: {
                    clientAttestationJwt: jwt({
                        cnf: {
                            jwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
                        },
                    }),
                    clientAttestationPopJwt: jwt({ jti: "used" }),
                },
            },
        });

        await expect(check()).rejects.toMatchObject({ code: "invalid_client" });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                outcome: "failure",
                reason: "The wallet attestation was refused",
                diagnosis:
                    "The client attestation proof of possession was already used",
            }),
        );
    });

    it.each([
        ["names no session", async () => undefined],
        ["names an unknown one", () => Promise.reject(new Error("not found"))],
    ])("still answers invalid_client when the request %s", async (_n, find) => {
        const { events, check } = setup({ verify: refused, findSubject: find });

        await expect(check()).rejects.toMatchObject({ code: "invalid_client" });
        expect(events.recordQuietly).not.toHaveBeenCalled();
    });
});

describe("offerOfPushedRequest", () => {
    it("refuses an offer that was redeemed already", async () => {
        const sessions = {
            getIssuanceForWalletReference: vi.fn().mockResolvedValue({
                id: "session-1",
                consumed: true,
                createdAt: new Date(),
            }),
        };
        await expect(
            offerOfPushedRequest(sessions, "tenant-1", "issuer-state"),
        ).rejects.toMatchObject({ code: "invalid_request" });
        await expect(
            offerOfPushedRequest(sessions, "tenant-1", undefined),
        ).resolves.toBeUndefined();
    });
});
