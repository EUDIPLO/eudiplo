import { HttpException } from "@nestjs/common";
import {
    Oauth2ResourceUnauthorizedError,
    Oauth2ServerErrorResponseError,
} from "@openid4vc/oauth2";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { CredentialNotificationNotFound } from "./application/record-credential-notification.js";
import { Oid4vciController } from "./oid4vci.controller.js";

describe("Oid4vciController notification endpoint", () => {
    function notify(error: unknown): Promise<unknown> {
        const controller = new Oid4vciController(
            { handleNotification: vi.fn().mockRejectedValue(error) } as never,
            {} as never,
        );
        return controller
            .notifications(
                {
                    notification_id: "notification",
                    event: "credential_accepted",
                },
                {
                    body: {},
                    headers: {},
                    method: "POST",
                    url: "/notification",
                } as Request,
                "tenant",
                { setHeader: vi.fn() } as unknown as Response,
            )
            .then(
                () => {
                    throw new Error("expected a rejection");
                },
                (rejection: unknown) => rejection,
            );
    }

    it("answers an unknown notification_id with invalid_notification_id", async () => {
        const error = await notify(
            new CredentialNotificationNotFound("notification"),
        );
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(400);
        expect((error as HttpException).getResponse()).toEqual({
            error: "invalid_notification_id",
            error_description:
                "The notification_id is invalid or does not belong to the access token",
        });
    });

    it("passes other errors through", async () => {
        const failure = new Error("database unavailable");
        expect(await notify(failure)).toBe(failure);
    });
});

describe("Oid4vciController credential endpoint errors", () => {
    const setHeader = vi.fn();
    function requestCredential(error: unknown): Promise<unknown> {
        setHeader.mockClear();
        const controller = new Oid4vciController(
            { getCredential: vi.fn().mockRejectedValue(error) } as never,
            {} as never,
        );
        return controller
            .credential(
                {
                    body: {},
                    headers: { "content-type": "application/json" },
                    method: "POST",
                    url: "/credential",
                } as Request,
                { setHeader } as unknown as Response,
                "tenant",
            )
            .then(
                () => {
                    throw new Error("expected a rejection");
                },
                (rejection: unknown) => rejection,
            );
    }

    it.each([
        [
            "invalid_dpop_proof",
            "Dpop jwt with jti value 'j' has already been used.",
        ],
        ["invalid_token", "Token is not valid"],
    ])(
        "answers a refused access with 401 %s and the challenge of the failure",
        async (code, description) => {
            const error = await requestCredential(
                new Oauth2ResourceUnauthorizedError("refused", {
                    scheme: "DPoP",
                    error: code,
                    error_description: description,
                }),
            );
            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(401);
            expect((error as HttpException).getResponse()).toEqual({
                error: code,
                error_description: description,
            });
            const [name, value] = setHeader.mock.calls[0];
            expect(name).toBe("WWW-Authenticate");
            expect(value).toContain("DPoP ");
            expect(value).toContain(`error="${code}"`);
        },
    );

    it("limits the description to the characters RFC 6750 allows, in the body and the header", async () => {
        const error = await requestCredential(
            new Oauth2ResourceUnauthorizedError("refused", {
                scheme: "DPoP",
                error: "invalid_token",
                error_description:
                    'Invalid "payload"\n\t- C:\\exp \u2013 expected number',
                additionalPayload: { algs: "ES256" },
            }),
        );
        expect((error as HttpException).getResponse()).toEqual({
            error: "invalid_token",
            error_description: "Invalid payload - C: exp expected number",
        });
        expect(setHeader).toHaveBeenCalledWith(
            "WWW-Authenticate",
            'DPoP error="invalid_token", error_description="Invalid payload - C: exp expected number", algs="ES256"',
        );
    });

    it("answers a request without a token with 401 invalid_token and the accepted schemes", async () => {
        const error = await requestCredential(
            new Oauth2ResourceUnauthorizedError("No 'Authorization' header", [
                { scheme: "DPoP" },
                { scheme: "Bearer" },
            ]),
        );
        expect((error as HttpException).getStatus()).toBe(401);
        expect((error as HttpException).getResponse()).toMatchObject({
            error: "invalid_token",
        });
        expect(setHeader.mock.calls[0][1]).toBe("DPoP, Bearer");
    });

    it("leaves a description without an allowed character out of the header", async () => {
        const error = await requestCredential(
            new Oauth2ResourceUnauthorizedError("refused", {
                scheme: "DPoP",
                error: "invalid_token",
                error_description: "\u5ba1\u6838",
            }),
        );
        expect((error as HttpException).getResponse()).toEqual({
            error: "invalid_token",
            error_description: "The request has no valid access token",
        });
        expect(setHeader.mock.calls[0][1]).toBe('DPoP error="invalid_token"');
    });

    it("passes a server error through", async () => {
        const failure = new Oauth2ServerErrorResponseError(
            {
                error: "server_error",
                error_description: "Unable to decrypt credential request",
            },
            { status: 500 },
        );
        expect(await requestCredential(failure)).toBe(failure);
    });

    it("answers an OAuth error below 500 with invalid_credential_request", async () => {
        const error = await requestCredential(
            new Oauth2ServerErrorResponseError(
                { error: "invalid_request", error_description: "bad" },
                { status: 400, internalMessage: "bad request" },
            ),
        );
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(400);
        expect((error as HttpException).getResponse()).toMatchObject({
            error: "invalid_credential_request",
        });
    });

    it("answers other errors with invalid_credential_request", async () => {
        const error = await requestCredential(new Error("malformed"));
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(400);
        expect((error as HttpException).getResponse()).toEqual({
            error: "invalid_credential_request",
            error_description: "malformed",
        });
    });
});

describe("Oid4vciController encrypted request body", () => {
    function streamingRequest(chunks: Buffer[]) {
        const listeners: Record<string, ((arg?: unknown) => void)[]> = {};
        const req = {
            body: {},
            headers: {
                "content-type": "application/openid4vci-credential-request+jwt",
            },
            method: "POST",
            url: "/deferred_credential",
            destroy: vi.fn(),
            on(event: string, listener: (arg?: unknown) => void) {
                (listeners[event] ??= []).push(listener);
                if (event === "end") {
                    queueMicrotask(() => {
                        for (const chunk of chunks) {
                            for (const onData of listeners.data ?? []) {
                                onData(chunk);
                            }
                        }
                        for (const onEnd of listeners.end ?? []) onEnd();
                    });
                }
                return req;
            },
        };
        return req;
    }

    it("stops reading an unparsed body above 10 MB", async () => {
        const getDeferredCredential = vi.fn();
        const controller = new Oid4vciController(
            { getDeferredCredential } as never,
            {} as never,
        );
        const req = streamingRequest([
            Buffer.alloc(6 * 1024 * 1024),
            Buffer.alloc(6 * 1024 * 1024),
        ]);

        const error = await controller
            .deferredCredential(req as unknown as Request, "tenant", {
                setHeader: vi.fn(),
            } as unknown as Response)
            .catch((rejection: unknown) => rejection);

        expect((error as HttpException).getResponse()).toEqual({
            error: "invalid_encryption_parameters",
            error_description: "Encrypted credential request body is too large",
        });
        expect(req.destroy).toHaveBeenCalled();
        expect(getDeferredCredential).not.toHaveBeenCalled();
    });

    it("answers a pending transaction with HTTP 202 and a ready one with the default status", async () => {
        for (const pending of [true, false]) {
            const controller = new Oid4vciController(
                {
                    getDeferredCredential: vi.fn().mockResolvedValue({
                        deferredCredentialResponse: { transaction_id: "tx" },
                        pending,
                    }),
                } as never,
                {} as never,
            );
            const res = { setHeader: vi.fn(), status: vi.fn() };
            const req = streamingRequest([Buffer.from("a.b.c.d.e")]);

            await expect(
                controller.deferredCredential(
                    req as unknown as Request,
                    "tenant",
                    res as unknown as Response,
                ),
            ).resolves.toEqual({ transaction_id: "tx" });
            if (pending) expect(res.status).toHaveBeenCalledWith(202);
            else expect(res.status).not.toHaveBeenCalled();
        }
    });

    it("reads an unparsed body below the limit", async () => {
        const getDeferredCredential = vi.fn().mockResolvedValue({
            deferredCredentialResponse: { credential: "c" },
        });
        const controller = new Oid4vciController(
            { getDeferredCredential } as never,
            {} as never,
        );

        await controller.deferredCredential(
            streamingRequest([
                Buffer.from("a.b"),
                Buffer.from(".c.d.e"),
            ]) as unknown as Request,
            "tenant",
            { setHeader: vi.fn() } as unknown as Response,
        );

        expect(getDeferredCredential).toHaveBeenCalledWith(
            expect.objectContaining({ body: "a.b.c.d.e" }),
            "tenant",
        );
    });
});
