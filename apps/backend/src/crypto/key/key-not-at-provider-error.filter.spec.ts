import { type ArgumentsHost, Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyNotAtProviderErrorFilter } from "./key-not-at-provider-error.filter.js";
import { KeyNotAtProviderError } from "./kms/external-key-reference.js";

describe("KeyNotAtProviderErrorFilter", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("answers 409 with the reason", () => {
        vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const json = vi.fn();
        const status = vi.fn().mockReturnValue({ json });
        const host = {
            switchToHttp: () => ({
                getResponse: () => ({ status }),
                getRequest: () => ({
                    method: "POST",
                    path: "/key-chain/key/rotate",
                    url: "/key-chain/key/rotate",
                }),
            }),
        } as unknown as ArgumentsHost;

        new KeyNotAtProviderErrorFilter().catch(
            new KeyNotAtProviderError("vault"),
            host,
        );

        expect(status).toHaveBeenCalledWith(409);
        expect(json.mock.calls[0][0].message).toMatch(
            /KMS provider 'vault' holds its keys outside the database/,
        );
    });
});
