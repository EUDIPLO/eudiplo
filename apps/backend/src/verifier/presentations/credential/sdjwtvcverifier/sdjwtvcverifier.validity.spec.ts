import { ES256 } from "@owf/crypto";
import { describe, expect, it, vi } from "vitest";
import type { VerifierOptions } from "../../../../trust/types.js";
import { SdjwtvcverifierService } from "./sdjwtvcverifier.service.js";

/**
 * The validity period of a presented SD-JWT VC (`nbf` and `exp`, ETSI TS
 * 119 472-1 EAA-5.2.7.1), checked by the real @sd-jwt/sd-jwt-vc library with
 * the verifier's clock tolerance (`skewSeconds`). The issuer is resolved
 * through OpenID Federation, so no certificate chain is needed.
 */

const ISSUER = "https://issuer.example.org";
const KID = "issuer-key";
const SKEW_SECONDS = 60;

const b64url = (value: string | ArrayBuffer) =>
    Buffer.from(
        typeof value === "string" ? value : new Uint8Array(value),
    ).toString("base64url");

async function setup() {
    const keys = (await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
    )) as CryptoKeyPair;
    const { kty, crv, x, y } = await crypto.subtle.exportKey(
        "jwk",
        keys.publicKey,
    );
    const jwk = { kty, crv, x, y, kid: KID };
    const service = new SdjwtvcverifierService(
        {} as any,
        { getCryptoFromJwk: () => ES256 } as any,
        {} as any,
        {} as any,
        {
            resolveCredentialIssuerKey: vi.fn().mockResolvedValue({
                jwk,
                resolution: {
                    entityId: ISSUER,
                    trustAnchor: "https://ta.example.org",
                    trustChain: ["ec", "ss", "ta"],
                    metadata: {
                        openid_credential_issuer: { jwks: { keys: [jwk] } },
                    },
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
            }),
        } as any,
        { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as any,
    );

    /** Verifies an SD-JWT VC whose payload carries these time claims. */
    return async (times: Record<string, number>) => {
        const data = `${b64url(JSON.stringify({ alg: "ES256", typ: "dc+sd-jwt", kid: KID }))}.${b64url(
            JSON.stringify({
                iss: ISSUER,
                vct: "urn:eudi:pid:1",
                _sd_alg: "sha-256",
                given_name: "Erika",
                ...times,
            }),
        )}`;
        const signature = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            keys.privateKey,
            new TextEncoder().encode(data),
        );
        return service.verify(`${data}.${b64url(signature)}~`, {
            federationTrustSource: {
                tenantId: "tenant-a",
                mode: "federation-only",
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
            policy: {
                requireX5c: false,
                revocation: { enabled: false, failClosed: false },
            },
            skewSeconds: SKEW_SECONDS,
        } as VerifierOptions);
    };
}

describe("SdjwtvcverifierService validity period", () => {
    const now = () => Math.floor(Date.now() / 1000);

    it("accepts a credential whose nbf has passed", async () => {
        const verify = await setup();
        const result = await verify({
            iat: now() - 3600,
            nbf: now() - 3600,
            exp: now() + 3600,
        });
        expect(result.payload).toMatchObject({ given_name: "Erika" });
    });

    it("accepts an nbf ahead of the verifier's clock within the tolerance", async () => {
        const verify = await setup();
        const result = await verify({
            nbf: now() + SKEW_SECONDS - 10,
            exp: now() + 3600,
        });
        expect(result.payload).toMatchObject({ given_name: "Erika" });
    });

    it("rejects a credential that is not yet valid beyond the tolerance", async () => {
        const verify = await setup();
        await expect(
            verify({ nbf: now() + SKEW_SECONDS + 60, exp: now() + 7200 }),
        ).rejects.toThrow(/not yet valid/);
    });
});
