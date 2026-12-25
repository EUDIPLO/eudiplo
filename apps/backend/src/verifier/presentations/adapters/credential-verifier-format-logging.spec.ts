import { describe, expect, it, vi } from "vitest";
import type { CredentialVerificationContext } from "../domain/credential-verifier-format.js";
import { MdocCredentialVerifierFormat } from "./mdoc-credential-verifier-format.js";
import { SdJwtCredentialVerifierFormat } from "./sd-jwt-credential-verifier-format.js";

const FAMILY_NAME = "Mustermann";

/** A logger that keeps what every level was called with. */
function recordingLogger() {
    const entries: unknown[][] = [];
    const record = (...args: unknown[]) => void entries.push(args);
    return {
        entries,
        logger: {
            setContext: vi.fn(),
            trace: record,
            debug: record,
            info: record,
            warn: record,
            error: record,
            fatal: record,
        } as any,
    };
}

const context = (path: string[]) =>
    ({
        credentialId: "pid",
        claims: [{ path }],
        options: {},
        binding: {
            protocol: "openid4vp",
            sessionNonce: "nonce",
            sessionClientId: "x509_hash:abc",
            sessionResponseUri: "https://verifier.example/response",
        },
    }) as unknown as CredentialVerificationContext;

// These adapters never log claim values, at any level.
describe("credential verifier formats", () => {
    it("log the claim keys of an SD-JWT VC, not their values", async () => {
        const { entries, logger } = recordingLogger();
        const format = new SdJwtCredentialVerifierFormat(
            {
                verify: async () => ({
                    payload: { vct: "urn:pid", family_name: FAMILY_NAME },
                }),
            } as any,
            logger,
        );

        const result = await format.verify("sd-jwt", context(["family_name"]));

        expect(result).toMatchObject({
            verified: true,
            claims: { family_name: FAMILY_NAME },
        });
        const logged = JSON.stringify(entries);
        expect(logged).toContain("family_name");
        expect(logged).not.toContain(FAMILY_NAME);
    });

    it("log the claim keys of an mDOC, not their values", async () => {
        const { entries, logger } = recordingLogger();
        const format = new MdocCredentialVerifierFormat(
            {
                verify: async () => ({
                    verified: true,
                    docType: "eu.europa.ec.eudi.pid.1",
                    claims: { family_name: FAMILY_NAME },
                }),
            } as any,
            logger,
        );

        const result = await format.verify(
            "mdoc",
            context(["eu.europa.ec.eudi.pid.1", "family_name"]),
        );

        expect(result).toMatchObject({
            verified: true,
            claims: { family_name: FAMILY_NAME },
        });
        const logged = JSON.stringify(entries);
        expect(logged).toContain("family_name");
        expect(logged).not.toContain(FAMILY_NAME);
    });
});
