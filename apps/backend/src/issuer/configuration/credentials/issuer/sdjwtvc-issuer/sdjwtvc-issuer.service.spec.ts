import { createHash } from "node:crypto";
import type { ConfigService } from "@nestjs/config";
import { describe, expect, it, vi } from "vitest";
import { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import type { KeyChainEntity } from "../../../../../crypto/key/entities/key-chain.entity.js";
import type { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { StatusListService } from "../../../../status-list/status-list.service.js";
import type { CredentialSettings } from "../../credential-settings.js";
import type { CredentialConfiguration } from "../../domain/credential-configuration.js";
import { CredentialOutlivesSigningCertificate } from "../../domain/signing-certificate-coverage.js";
import { SdjwtvcIssuerService } from "./sdjwtvc-issuer.service.js";

const DAY = 24 * 60 * 60;

/** A PEM block around bytes; only its body is read and hashed. */
const LEAF = `-----BEGIN CERTIFICATE-----\n${Buffer.from([1, 2, 3]).toString("base64")}\n-----END CERTIFICATE-----`;

/**
 * A service whose signing certificate chain is valid for `certificateDays`,
 * of a key chain with these `credentialHeaders`.
 */
function service(
    certificateDays: number,
    credentialHeaders?: Record<string, boolean>,
) {
    const certificateEnd = new Date(Date.now() + certificateDays * DAY * 1000);
    const certService = new CertService(
        {} as KeyChainService,
        {
            getOrThrow: () => "https://issuer.example",
        } as unknown as ConfigService,
    );
    vi.spyOn(certService, "find").mockResolvedValue({
        id: "attestation",
        tenantId: "tenant",
        keyId: "attestation",
        crt: [LEAF],
        keyChain: {
            activeJwk: { kid: "k" },
            credentialHeaders,
        } as unknown as KeyChainEntity,
    });
    vi.spyOn(certService, "validityEnd").mockReturnValue(certificateEnd);
    const keyChainService = {
        getSigningAlg: vi.fn().mockResolvedValue("ES256"),
        signer: vi.fn().mockResolvedValue(async () => "c2ln"),
    } as unknown as KeyChainService;
    return new SdjwtvcIssuerService(
        certService,
        { publicUrl: "https://issuer.example" } as CredentialSettings,
        {} as StatusListService,
        keyChainService,
    );
}

function issue(
    issuer: SdjwtvcIssuerService,
    lifeTime?: number,
    offerLifetimeSeconds?: number,
) {
    return issuer.issue({
        credentialConfiguration: {
            id: "pid",
            config: { format: "dc+sd-jwt" },
            vct: "urn:example:pid",
            lifeTime,
            fields: [],
        } as unknown as CredentialConfiguration,
        session: { id: "session", tenantId: "tenant" } as SessionData,
        claims: { given_name: "Erika" },
        offerLifetimeSeconds,
    });
}

function payloadOf(sdJwt: string): { exp?: number } {
    const jwt = sdJwt.split("~")[0];
    return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
}

describe("SdjwtvcIssuerService expiry within the signing certificate", () => {
    it("issues a configured lifetime the certificate chain covers", async () => {
        const credential = await issue(service(30), 7 * DAY);
        const { exp } = payloadOf(credential);
        const now = Math.floor(Date.now() / 1000);
        expect(exp).toBeGreaterThanOrEqual(now + 7 * DAY);
        // Rounded up to the hour at most.
        expect(exp).toBeLessThanOrEqual(now + 7 * DAY + 3600);
    });

    it("refuses a configured lifetime that outlives the certificate chain", async () => {
        await expect(issue(service(30), 60 * DAY)).rejects.toBeInstanceOf(
            CredentialOutlivesSigningCertificate,
        );
    });

    it("issues a credential without lifeTime without exp, as before", async () => {
        const credential = await issue(service(30));
        expect(payloadOf(credential).exp).toBeUndefined();
    });

    it.each([
        ["shorter than lifeTime", 7 * DAY, DAY, DAY],
        ["equal to lifeTime", DAY, DAY, DAY],
        ["without lifeTime", undefined, DAY, DAY],
        // lifeTime shortened after the offer was created
        ["longer than lifeTime", DAY, 2 * DAY, DAY],
    ])(
        "issues the offer lifetime %s",
        async (_label, lifeTime, offer, expected) => {
            const now = Math.floor(Date.now() / 1000);
            const credential = await issue(service(30), lifeTime, offer);
            const { exp } = payloadOf(credential);
            expect(exp).toBeGreaterThanOrEqual(now + expected);
            expect(exp).toBeLessThanOrEqual(now + expected + 3600);
        },
    );

    it("refuses an offer lifetime that outlives the certificate chain, also without lifeTime", async () => {
        await expect(
            issue(service(30), undefined, 60 * DAY),
        ).rejects.toBeInstanceOf(CredentialOutlivesSigningCertificate);
    });
});

function headerOf(sdJwt: string): Record<string, unknown> {
    const jwt = sdJwt.split("~")[0];
    return JSON.parse(Buffer.from(jwt.split(".")[0], "base64url").toString());
}

describe("SdjwtvcIssuerService certificate headers", () => {
    const thumbprint = createHash("sha256")
        .update(Buffer.from([1, 2, 3]))
        .digest("base64url");
    const x5c = [Buffer.from([1, 2, 3]).toString("base64")];

    it("carries only x5c without the key chain setting", async () => {
        const header = headerOf(await issue(service(30)));
        expect(header.x5c).toEqual(x5c);
        expect(header).not.toHaveProperty("x5u");
        expect(header).not.toHaveProperty("x5t#S256");
    });

    it("adds x5u and x5t#S256 of the leaf next to x5c", async () => {
        const header = headerOf(
            await issue(service(30, { x5u: true, thumbprint: true })),
        );
        expect(header.x5c).toEqual(x5c);
        expect(header["x5t#S256"]).toBe(thumbprint);
        expect(header.x5u).toBe(
            `https://issuer.example/issuers/tenant/key-chains/attestation/certificates/${thumbprint}`,
        );
    });
});

describe("SdjwtvcIssuerService certificate headers with OpenID Federation", () => {
    it("adds neither x5u nor x5t#S256 to a credential without x5c", async () => {
        const issuer = service(30, { x5u: true, thumbprint: true });
        const credential = await issuer.issue({
            credentialConfiguration: {
                id: "pid",
                config: { format: "dc+sd-jwt" },
                vct: "urn:example:pid",
                sdJwtTrustFormat: "federation",
                fields: [],
            } as unknown as CredentialConfiguration,
            session: { id: "session", tenantId: "tenant" } as SessionData,
            claims: { given_name: "Erika" },
            federationEntityId: "https://issuer.example/issuers/tenant",
        });
        const header = headerOf(credential);
        expect(header.kid).toBe("k");
        expect(header).not.toHaveProperty("x5c");
        expect(header).not.toHaveProperty("x5u");
        expect(header).not.toHaveProperty("x5t#S256");
    });
});
