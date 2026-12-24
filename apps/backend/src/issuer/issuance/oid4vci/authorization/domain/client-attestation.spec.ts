import { HttpStatus, UnauthorizedException } from "@nestjs/common";
import { calculateJwkThumbprint, UnsecuredJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { toOAuthHttpError } from "../../exceptions/token-error.exception.js";
import {
    assertPopUnused,
    clientAttestationLogDetail,
    verifyClientAttestation,
} from "./client-attestation.js";
import { OAuthError } from "./oauth-error.js";

/** A registry no test of the attestation check itself reaches. */
const NO_REPLAY = {
    registry: { register: async () => true },
    attestation: undefined,
};

describe("verifyClientAttestation", () => {
    const rejected = () =>
        Promise.reject(
            new UnauthorizedException(
                "Wallet provider certificate is not trusted - no matching entity in trust list",
            ),
        );

    it.each([
        { endpoint: "par" as const, status: HttpStatus.BAD_REQUEST },
        { endpoint: "token" as const, status: HttpStatus.UNAUTHORIZED },
    ])(
        "answers a rejected attestation at $endpoint with invalid_client and HTTP $status",
        async ({ endpoint, status }) => {
            const error = await verifyClientAttestation(
                endpoint,
                rejected,
                "tenant t",
                NO_REPLAY,
            ).catch((e) => e);

            expect(error).toBeInstanceOf(OAuthError);
            expect(error.logDetail).toContain(
                "tenant t: Wallet provider certificate is not trusted",
            );

            // The reason is logged, not returned.
            const logger = { warn: vi.fn(), error: vi.fn() };
            const response = toOAuthHttpError(error, logger) as {
                getStatus(): number;
                getResponse(): unknown;
            };
            expect(response.getStatus()).toBe(status);
            expect(response.getResponse()).toEqual({
                error: "invalid_client",
                error_description: "Client attestation validation failed",
            });
            expect(logger.warn).toHaveBeenCalledWith(error.logDetail);
        },
    );

    it("rejects the client on any error of the check", async () => {
        await expect(
            verifyClientAttestation(
                "token",
                () => Promise.reject(new Error("trust list unavailable")),
                "tenant t",
                NO_REPLAY,
            ),
        ).rejects.toMatchObject({ code: "invalid_client" });
    });

    it("logs Unknown error for a rejection that is not an Error", async () => {
        await expect(
            verifyClientAttestation(
                "par",
                () => Promise.reject("x"),
                "tenant t",
                NO_REPLAY,
            ),
        ).rejects.toMatchObject({
            logDetail: expect.stringMatching(/Unknown error$/),
        });
    });

    it("logs the reason that a fixed message keeps as cause", async () => {
        const reason =
            "Failed to fetch trust list from http://eudiplo-internal:3000/issuers/t/trust-list/w: connect ECONNREFUSED";
        const error = await verifyClientAttestation(
            "par",
            () =>
                Promise.reject(
                    new UnauthorizedException(
                        "Wallet provider trust lists could not be loaded",
                        { cause: new Error(reason) },
                    ),
                ),
            "tenant t",
            NO_REPLAY,
        ).catch((e) => e);

        expect(error.logDetail).toBe(
            `Client attestation validation failed for tenant t: Wallet provider trust lists could not be loaded: ${reason}`,
        );
    });

    it("names the issuer the refused attestation claims in the log only", async () => {
        const error = await verifyClientAttestation(
            "par",
            rejected,
            "tenant t",
            {
                ...NO_REPLAY,
                attestation: {
                    clientAttestationJwt: new UnsecuredJWT({
                        iss: "https://claimed.example",
                    }).encode(),
                },
            },
        ).catch((e) => e);

        expect(error.logDetail).toContain("https://claimed.example");
        expect(error.description).not.toContain("claimed.example");
    });

    it("resolves when the attestation is accepted", async () => {
        await expect(
            verifyClientAttestation(
                "par",
                async () => undefined,
                "tenant t",
                NO_REPLAY,
            ),
        ).resolves.toBeUndefined();
    });
});

describe("clientAttestationLogDetail", () => {
    const prefix = "Client attestation validation failed for tenant t: ";

    it("adds a cause that the message hides", () => {
        expect(
            clientAttestationLogDetail(
                "tenant t",
                new Error("Wallet attestation verification failed", {
                    cause: new Error("list at http://internal unreachable"),
                }),
            ),
        ).toBe(
            `${prefix}Wallet attestation verification failed: list at http://internal unreachable`,
        );
    });

    it("does not repeat a cause that the message already names", () => {
        expect(
            clientAttestationLogDetail(
                "tenant t",
                new Error(
                    "Wallet attestation verification failed: jwt has expired",
                    { cause: new Error("jwt has expired") },
                ),
            ),
        ).toBe(
            `${prefix}Wallet attestation verification failed: jwt has expired`,
        );
    });

    it("gives the message of an error without cause", () => {
        expect(
            clientAttestationLogDetail(
                "tenant t",
                new Error("Wallet provider certificate is not trusted"),
            ),
        ).toBe(`${prefix}Wallet provider certificate is not trusted`);
    });

    it("names the issuer the refused attestation claims", () => {
        expect(
            clientAttestationLogDetail(
                "tenant t",
                new Error("not trusted"),
                new UnsecuredJWT({ iss: "https://claimed.example" }).encode(),
            ),
        ).toBe(
            `${prefix}not trusted (the attestation names the issuer "https://claimed.example")`,
        );
    });

    it("says Unknown error for a value that is not an Error", () => {
        expect(clientAttestationLogDetail("tenant t", "x")).toBe(
            `${prefix}Unknown error`,
        );
    });
});

describe("assertPopUnused", () => {
    const jwt = (payload: Record<string, unknown>) =>
        [
            Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url"),
            Buffer.from(JSON.stringify(payload)).toString("base64url"),
            "signature",
        ].join(".");
    const instanceKey = {
        kty: "EC",
        crv: "P-256",
        x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
        y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
    };
    const attestation = (pop: Record<string, unknown> | undefined) => ({
        clientAttestationJwt: jwt({ cnf: { jwk: instanceKey } }),
        clientAttestationPopJwt: pop ? jwt(pop) : undefined,
    });
    const NOW = new Date("2026-12-23T10:00:00.000Z");

    it("records the proof for the client instance key while it is fresh, apart from DPoP proofs", async () => {
        const registry = { register: vi.fn(async () => true) };
        const iat = NOW.getTime() / 1000 - 10;

        await assertPopUnused(registry, attestation({ jti: "j-1", iat }), NOW);

        expect(registry.register).toHaveBeenCalledExactlyOnceWith(
            await calculateJwkThumbprint(instanceKey, "sha256"),
            "client-attestation-pop:j-1",
            new Date((iat + 3900) * 1000),
        );
    });

    it("refuses a proof that was presented before", async () => {
        const registry = { register: vi.fn(async () => false) };
        await expect(
            assertPopUnused(registry, attestation({ jti: "j-1" }), NOW),
        ).rejects.toThrow("already used");
    });

    it.each([
        ["no attestation", undefined],
        ["the DPoP-bound method without a proof", attestation(undefined)],
        ["a proof without jti", attestation({ iat: 1 })],
    ])("records nothing for %s", async (_label, presented) => {
        const registry = { register: vi.fn(async () => true) };
        await assertPopUnused(registry, presented, NOW);
        expect(registry.register).not.toHaveBeenCalled();
    });
});

describe("verifyClientAttestation with a replay registry", () => {
    const presented = {
        clientAttestationJwt: `e30.${Buffer.from(
            JSON.stringify({
                cnf: {
                    jwk: {
                        kty: "EC",
                        crv: "P-256",
                        x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
                        y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
                    },
                },
            }),
        ).toString("base64url")}.s`,
        clientAttestationPopJwt: `e30.${Buffer.from(
            JSON.stringify({ jti: "j-1" }),
        ).toString("base64url")}.s`,
    };

    it("answers a replayed proof with invalid_client", async () => {
        const error = await verifyClientAttestation(
            "token",
            async () => undefined,
            "tenant t",
            {
                registry: { register: async () => false },
                attestation: presented,
            },
        ).catch((e) => e);
        expect(error).toBeInstanceOf(OAuthError);
        expect(error.code).toBe("invalid_client");
    });

    it("passes a failure of the registry on as it is, not as a rejected client", async () => {
        const failure = new Error("database unavailable");
        await expect(
            verifyClientAttestation(
                "token",
                async () => undefined,
                "tenant t",
                {
                    registry: { register: () => Promise.reject(failure) },
                    attestation: presented,
                },
            ),
        ).rejects.toBe(failure);
    });

    it("records nothing for an attestation that was refused", async () => {
        const register = vi.fn(async () => true);
        await verifyClientAttestation(
            "par",
            () => Promise.reject(new Error("untrusted")),
            "tenant t",
            { registry: { register }, attestation: presented },
        ).catch(() => undefined);
        expect(register).not.toHaveBeenCalled();
    });
});
