import { describe, expect, it, vi } from "vitest";
import type { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import type { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { StatusListService } from "../../../../status-list/status-list.service.js";
import type { CredentialSettings } from "../../credential-settings.js";
import type { CredentialConfiguration } from "../../domain/credential-configuration.js";
import { CredentialOutlivesSigningCertificate } from "../../domain/signing-certificate-coverage.js";
import { SdjwtvcIssuerService } from "./sdjwtvc-issuer.service.js";

const DAY = 24 * 60 * 60;

/** A service whose signing certificate chain is valid for `certificateDays`. */
function service(certificateDays: number) {
    const certificateEnd = new Date(Date.now() + certificateDays * DAY * 1000);
    const certService = {
        find: vi.fn().mockResolvedValue({
            keyId: "attestation",
            crt: [],
            keyChain: { activeJwk: { kid: "k" } },
        }),
        validityEnd: () => certificateEnd,
        getCertChain: () => [],
    } as unknown as CertService;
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
