import {
    type ArgumentsHost,
    BadRequestException,
    ConflictException,
    HttpStatus,
    Logger,
} from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";
import {
    ClientIdTaken,
    ClientsManagedByIdentityProvider,
} from "./auth/client/domain/client-data.js";
import { TenantNotFound } from "./auth/tenant/domain/tenant-data.js";
import { CredentialConfigurationNotFound } from "./issuer/configuration/credentials/domain/credential-configuration.js";
import { IssuanceConfigurationNotFound } from "./issuer/configuration/issuance/domain/issuance-configuration.js";
import { TokenErrorException } from "./issuer/issuance/oid4vci/exceptions/token-error.exception.js";
import { SessionNotFound } from "./session/application/session-errors.js";
import { TooManySessionStreams } from "./session/session-stream-slots.js";

function respond(exception: unknown) {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const host = {
        switchToHttp: () => ({
            getResponse: () => ({ status }),
            getRequest: () => ({ method: "GET", path: "/x", url: "/x" }),
        }),
    } as unknown as ArgumentsHost;
    new AllExceptionsFilter().catch(exception, host);
    return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
}

function statusFor(exception: unknown): number {
    return respond(exception).status;
}

describe("AllExceptionsFilter", () => {
    it.each([
        ["session", new SessionNotFound()],
        ["tenant", new TenantNotFound("t1")],
        ["issuance configuration", new IssuanceConfigurationNotFound("t1")],
        [
            "credential configuration",
            new CredentialConfigurationNotFound("t1", "c1"),
        ],
    ])("maps a missing %s to 404", (_name, error) => {
        expect(statusFor(error)).toBe(404);
    });

    it("logs a refused request as a warning and a failure as an error", () => {
        const warn = vi.spyOn(Logger.prototype, "warn").mockReturnValue();
        const error = vi.spyOn(Logger.prototype, "error").mockReturnValue();
        const debug = vi.spyOn(Logger.prototype, "debug").mockReturnValue();
        try {
            respond(new BadRequestException("bad"));
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                '[GET] /x 400 - "bad"',
            );
            expect(error).not.toHaveBeenCalled();
            expect(debug).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("BadRequestException: bad"),
            );

            respond(new Error("broken"));
            expect(warn).toHaveBeenCalledOnce();
            expect(error).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("500"),
                expect.stringContaining("Error: broken"),
            );
        } finally {
            debug.mockRestore();
            warn.mockRestore();
            error.mockRestore();
        }
    });

    it("maps a conflict to 409 and keeps its message in production", () => {
        vi.stubEnv("NODE_ENV", "production");
        try {
            const { status, body } = respond(new ClientIdTaken("c1"));
            expect(status).toBe(409);
            expect(body.message).toBe("Client ID 'c1' is already in use");
            expect(respond(new Error("internal detail")).body.message).toBe(
                "Internal Server Error",
            );
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("maps an exceeded limit to 429 and keeps its message in production", () => {
        vi.stubEnv("NODE_ENV", "production");
        try {
            const { status, body } = respond(
                new TooManySessionStreams("client", 250),
            );
            expect(status).toBe(429);
            expect(body.message).toContain("this client (at most 250)");
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("maps what the instance does not offer to 501 and keeps its message in production", () => {
        vi.stubEnv("NODE_ENV", "production");
        try {
            const { status, body } = respond(
                new ClientsManagedByIdentityProvider(),
            );
            expect(status).toBe(501);
            expect(body).toMatchObject({
                statusCode: 501,
                error: "Not Implemented",
                message:
                    "Clients are managed in the identity provider (OIDC_PROVIDER=generic).",
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("keeps unknown errors as 500", () => {
        expect(statusFor(new Error("boom"))).toBe(500);
    });

    it("logs the description of an OAuth error and keeps its body", () => {
        const log = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            const { status, body } = respond(
                new TokenErrorException(
                    "invalid_client",
                    "Wallet attestation is not trusted",
                    HttpStatus.UNAUTHORIZED,
                ),
            );
            expect(status).toBe(401);
            expect(body).toMatchObject({
                error: "invalid_client",
                error_description: "Wallet attestation is not trusted",
            });
            expect(log.mock.calls[0][0]).toBe(
                '[GET] /x 401 - "Wallet attestation is not trusted"',
            );
            respond(new TokenErrorException("invalid_grant"));
            expect(log.mock.calls[1][0]).toBe('[GET] /x 400 - "invalid_grant"');
            respond(new BadRequestException("bad input"));
            expect(log.mock.calls[2][0]).toBe('[GET] /x 400 - "bad input"');
        } finally {
            log.mockRestore();
        }
    });

    describe("errorCode", () => {
        it("sends the errorCode option of an exception, without the former code", () => {
            const { body } = respond(
                new ConflictException("Key chain is in use", {
                    errorCode: "KEY_CHAIN_IN_USE",
                }),
            );
            expect(body).toMatchObject({
                statusCode: 409,
                message: "Key chain is in use",
                errorCode: "KEY_CHAIN_IN_USE",
            });
            expect(body).not.toHaveProperty("code");
        });

        it("sends the errorCode of a body with the body's other members", () => {
            const { body } = respond(
                new ConflictException({
                    errorCode: "TRUST_LIST_IN_USE",
                    message: "Trust list is in use",
                    references: [],
                }),
            );
            expect(body).toMatchObject({
                errorCode: "TRUST_LIST_IN_USE",
                message: "Trust list is in use",
                references: [],
            });
            expect(body).not.toHaveProperty("code");
        });

        it("prefers the errorCode option to the errorCode of the body", () => {
            const { body } = respond(
                new ConflictException(
                    { message: "x", errorCode: "OF_THE_BODY" },
                    { errorCode: "OF_THE_OPTION" },
                ),
            );
            expect(body.errorCode).toBe("OF_THE_OPTION");
        });

        it.each([
            ["no code", new BadRequestException("bad input"), undefined],
            [
                "an OAuth error",
                new TokenErrorException("invalid_grant", "expired"),
                undefined,
            ],
            [
                "a body that has only the former code",
                new BadRequestException({
                    message: "x",
                    code: "KEY_CHAIN_IN_USE",
                }),
                "KEY_CHAIN_IN_USE",
            ],
            [
                "an error that is not an HTTP exception",
                new Error("boom"),
                undefined,
            ],
            [
                "an errorCode in the body that is not an error code",
                new BadRequestException({ message: "x", errorCode: "abc" }),
                undefined,
            ],
        ])("adds no errorCode for %s", (_name, exception, code) => {
            const { body } = respond(exception);
            expect(body).not.toHaveProperty("errorCode");
            expect(body.code).toBe(code);
        });
    });
});
