import { HttpException } from "@nestjs/common";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { oid4vciBodyParseErrorHandler } from "./body-parse-error.middleware.js";

/** A JSON parse failure as body-parser reports it. */
function parseFailure(message = "Unterminated string in JSON at position 5") {
    return Object.assign(new SyntaxError(message), {
        type: "entity.parse.failed",
        status: 400,
        statusCode: 400,
        expose: true,
    });
}

function handle(err: unknown, path: string) {
    const next = vi.fn();
    oid4vciBodyParseErrorHandler(
        err,
        { path } as Request,
        {} as Response,
        next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    return next.mock.calls[0][0];
}

describe("oid4vciBodyParseErrorHandler", () => {
    it.each([
        ["/issuers/t1/vci/credential", "invalid_credential_request"],
        ["/issuers/t1/vci/credential/", "invalid_credential_request"],
        ["/issuers/t1/VCI/Credential", "invalid_credential_request"],
        ["/issuers/t1/vci/deferred_credential", "invalid_credential_request"],
        ["/issuers/t1/vci/notification", "invalid_notification_request"],
    ])("answers a body that does not parse at %s with %s", (path, error) => {
        const err = parseFailure();
        const forwarded = handle(err, path);
        expect(forwarded).toBeInstanceOf(HttpException);
        expect(forwarded.getStatus()).toBe(400);
        expect(forwarded.getResponse()).toEqual({
            error,
            error_description: err.message,
        });
        expect(forwarded.cause).toBe(err);
    });

    it.each([
        "/issuers/t1/vci/nonce",
        "/issuers/t1/vci/credential/extra",
        "/api/issuers/t1/vci/credential",
        "/api/tenants",
        "/issuers/t1/authorization-servers/x/token",
    ])("passes the parse failure at %s on unchanged", (path) => {
        const err = parseFailure();
        expect(handle(err, path)).toBe(err);
    });

    it("passes other body-parser errors on unchanged", () => {
        const tooLarge = Object.assign(new Error("request entity too large"), {
            type: "entity.too.large",
            status: 413,
        });
        expect(handle(tooLarge, "/issuers/t1/vci/credential")).toBe(tooLarge);
        const otherStatus = Object.assign(parseFailure(), { status: 413 });
        expect(handle(otherStatus, "/issuers/t1/vci/credential")).toBe(
            otherStatus,
        );
        const plain = new SyntaxError("not from the parser");
        expect(handle(plain, "/issuers/t1/vci/credential")).toBe(plain);
    });
});
