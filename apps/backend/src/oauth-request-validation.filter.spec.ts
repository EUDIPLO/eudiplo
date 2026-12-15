import { type ArgumentsHost, BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { OAuthRequestValidationFilter } from "./oauth-request-validation.filter.js";
import { createValidationException } from "./shared/common/zod/zod-schema.util.js";

function answer(exception: BadRequestException) {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const host = {
        switchToHttp: () => ({
            getResponse: () => ({ status }),
            getRequest: () => ({ method: "POST", path: "/par", url: "/par" }),
        }),
    } as unknown as ArgumentsHost;
    new OAuthRequestValidationFilter().catch(exception, host);
    expect(status).toHaveBeenCalledWith(400);
    return json.mock.calls[0][0];
}

describe("OAuthRequestValidationFilter", () => {
    it("answers a validation failure with invalid_request and keeps the issues", () => {
        const body = answer(
            createValidationException([
                {
                    path: ["client_id"],
                    message: "Invalid input",
                    code: "invalid_type",
                },
                { path: ["state"], message: "Expected string", code: "x" },
            ]),
        );
        expect(body).toMatchObject({
            error: "invalid_request",
            error_description:
                "client_id: Invalid input; state: Expected string",
            errors: [
                expect.objectContaining({ path: ["client_id"] }),
                expect.objectContaining({ path: ["state"] }),
            ],
        });
    });

    it("describes an issue of the whole request without a path", () => {
        const body = answer(
            createValidationException([
                { path: [], message: "Expected object", code: "x" },
            ]),
        );
        expect(body.error_description).toBe("Expected object");
    });

    it("leaves an OAuth error body as it is", () => {
        const body = answer(
            new BadRequestException({
                error: "invalid_authorization_details",
                error_description: "authorization_details must be an array",
            }),
        );
        expect(body).toMatchObject({
            error: "invalid_authorization_details",
            error_description: "authorization_details must be an array",
        });
    });

    it("leaves a plain 400 without issues as it is", () => {
        const body = answer(new BadRequestException("DPoP is required"));
        expect(body.error).toBe("Bad Request");
        expect(body.message).toBe("DPoP is required");
    });
});
