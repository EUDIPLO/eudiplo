import { describe, expect, it } from "vitest";
import {
    CredentialSigningFailed,
    signingServiceCall,
} from "./credential-signing-failed.js";

describe("signingServiceCall", () => {
    it("passes the signing service's result on", async () => {
        const sign = signingServiceCall(async (data: string) => `sig(${data})`);
        await expect(sign("payload")).resolves.toBe("sig(payload)");
    });

    it("turns a failure of the signing service into CredentialSigningFailed, keeping the cause for the log only", async () => {
        const cause = new Error("HSM slot 3 is not reachable");
        const error = await signingServiceCall(async () => {
            throw cause;
        })().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(CredentialSigningFailed);
        expect((error as CredentialSigningFailed).message).toBe(
            "The credential could not be signed",
        );
        expect((error as CredentialSigningFailed).cause).toBe(cause);
        expect((error as CredentialSigningFailed).logMessage).toBe(
            "The credential could not be signed: HSM slot 3 is not reachable",
        );
    });

    it("turns a synchronous failure into CredentialSigningFailed too", async () => {
        const sign = signingServiceCall((): string => {
            throw new Error("no key");
        });
        await expect(sign()).rejects.toBeInstanceOf(CredentialSigningFailed);
    });
});
