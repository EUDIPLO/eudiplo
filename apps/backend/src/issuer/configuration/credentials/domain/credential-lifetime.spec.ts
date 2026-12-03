import { describe, expect, it } from "vitest";
import {
    DEFAULT_MDOC_LIFETIME_SECONDS,
    effectiveCredentialLifetime,
    longestOfferCredentialLifetime,
    MAX_OFFER_CREDENTIAL_LIFETIME_SECONDS,
} from "./credential-lifetime.js";

const sdJwt = (lifeTime?: number) => ({
    lifeTime,
    config: { format: "dc+sd-jwt" },
});
const mdoc = (lifeTime?: number) => ({
    lifeTime,
    config: { format: "mso_mdoc" },
});

describe("effectiveCredentialLifetime", () => {
    it("uses lifeTime without an offer lifetime", () => {
        expect(effectiveCredentialLifetime(sdJwt(3600))).toEqual({
            seconds: 3600,
            source: "configuration",
        });
    });

    it("issues an SD-JWT VC without lifeTime without expiry", () => {
        expect(effectiveCredentialLifetime(sdJwt())).toEqual({});
    });

    it("uses the one-year default for an mDOC without lifeTime", () => {
        expect(effectiveCredentialLifetime(mdoc())).toEqual({
            seconds: DEFAULT_MDOC_LIFETIME_SECONDS,
            source: "default",
        });
    });

    it.each([
        [sdJwt(3600), 600],
        [sdJwt(), 600],
        [mdoc(3600), 600],
        [mdoc(), 600],
    ])("uses a shorter offer lifetime", (configuration, offer) => {
        expect(effectiveCredentialLifetime(configuration, offer)).toEqual({
            seconds: offer,
            source: "offer",
        });
    });

    it("keeps the configuration for an equal offer lifetime", () => {
        expect(effectiveCredentialLifetime(mdoc(600), 600)).toEqual({
            seconds: 600,
            source: "configuration",
        });
    });

    it("never extends lifeTime shortened after the offer", () => {
        expect(effectiveCredentialLifetime(sdJwt(300), 600)).toEqual({
            seconds: 300,
            source: "configuration",
        });
        expect(
            effectiveCredentialLifetime(
                mdoc(),
                DEFAULT_MDOC_LIFETIME_SECONDS + 1,
            ),
        ).toEqual({
            seconds: DEFAULT_MDOC_LIFETIME_SECONDS,
            source: "default",
        });
    });
});

describe("effectiveCredentialLifetime with an invalid offer lifetime", () => {
    it.each([
        Number.NaN,
        0,
        -1,
        1.5,
        MAX_OFFER_CREDENTIAL_LIFETIME_SECONDS + 1,
    ])("keeps the configured lifetime for %s", (offer) => {
        expect(effectiveCredentialLifetime(sdJwt(3600), offer)).toEqual({
            seconds: 3600,
            source: "configuration",
        });
        expect(effectiveCredentialLifetime(sdJwt(), offer)).toEqual({});
    });
});

describe("longestOfferCredentialLifetime", () => {
    it("is lifeTime, the mDOC default or unlimited", () => {
        expect(longestOfferCredentialLifetime(sdJwt(3600))).toBe(3600);
        expect(longestOfferCredentialLifetime(mdoc())).toBe(
            DEFAULT_MDOC_LIFETIME_SECONDS,
        );
        expect(longestOfferCredentialLifetime(sdJwt())).toBeUndefined();
    });

    it("is capped by the policy maximum", () => {
        expect(longestOfferCredentialLifetime(sdJwt(3600), 600)).toBe(600);
        expect(longestOfferCredentialLifetime(sdJwt(), 600)).toBe(600);
        expect(longestOfferCredentialLifetime(sdJwt(300), 600)).toBe(300);
    });
});
