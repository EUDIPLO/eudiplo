import { BadRequestException, Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MetadataFetchService } from "./metadata-fetch.service.js";

describe("MetadataFetchService", () => {
    const outbound = { getFollowingRedirects: vi.fn() };
    const service = new MetadataFetchService(outbound as never);

    beforeEach(() => {
        outbound.getFollowingRedirects.mockReset();
    });

    it("canonicalizes issuer URLs", () => {
        expect(
            service.buildCredentialIssuerMetadataUrl(
                "https://issuer.example/tenant/",
            ),
        ).toBe(
            "https://issuer.example/.well-known/openid-credential-issuer/tenant",
        );
    });

    it("keeps a metadata URL, but only strips the whole well-known path", () => {
        const metadataUrl =
            "https://issuer.example/.well-known/openid-credential-issuer/tenant";
        expect(service.buildCredentialIssuerMetadataUrl(metadataUrl)).toBe(
            metadataUrl,
        );
        expect(
            service.buildCredentialIssuerMetadataUrl(
                "https://issuer.example/.well-known/openid-credential-issuer-x",
            ),
        ).toBe(
            "https://issuer.example/.well-known/openid-credential-issuer/.well-known/openid-credential-issuer-x",
        );
    });

    it("rejects query parameters on issuer URLs", () => {
        expect(() =>
            service.buildCredentialIssuerMetadataUrl(
                "https://issuer.example?tenant=one",
            ),
        ).toThrow(BadRequestException);
    });

    it("normalizes raw JWT responses", async () => {
        outbound.getFollowingRedirects.mockResolvedValue({
            status: 200,
            url: "https://issuer.example/meta",
            body: "header.payload.signature",
        });

        await expect(
            service.fetch("https://issuer.example/meta"),
        ).resolves.toEqual({ signedJwt: "header.payload.signature" });
        expect(outbound.getFollowingRedirects).toHaveBeenCalledWith(
            "https://issuer.example/meta",
            expect.objectContaining({
                headers: { accept: "application/json" },
                timeoutMs: 5000,
                maxRedirects: 3,
            }),
        );
    });

    it("keeps every redirect on the requested origin", async () => {
        outbound.getFollowingRedirects.mockResolvedValue({
            status: 200,
            url: "https://issuer.example/meta",
            body: "{}",
        });
        await service.fetch("https://issuer.example/meta");
        expect(outbound.getFollowingRedirects).toHaveBeenCalledWith(
            "https://issuer.example/meta",
            expect.objectContaining({ sameOriginRedirects: true }),
        );
    });

    it.each([
        [
            "a policy refusal",
            () =>
                Promise.reject(
                    new BadRequestException(
                        "Outbound URL target resolves to a private or loopback IP",
                    ),
                ),
            "resolves to a private or loopback IP",
        ],
        [
            "a network error",
            () =>
                Promise.reject(new Error("connect ECONNREFUSED 10.0.0.7:443")),
            "ECONNREFUSED 10.0.0.7:443",
        ],
        [
            "an HTTP error",
            () =>
                Promise.resolve({
                    status: 503,
                    url: "https://issuer.example/final",
                    body: "",
                }),
            "HTTP 503",
        ],
        [
            "a body that is neither JSON nor a JWT",
            () =>
                Promise.resolve({
                    status: 200,
                    url: "https://issuer.example/final",
                    body: "<html></html>",
                }),
            "not valid JSON or JWT",
        ],
    ])(
        "answers %s with the same text and logs the reason",
        async (_name, download, reason) => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            outbound.getFollowingRedirects.mockImplementationOnce(download);

            const error = await service
                .fetch("https://issuer.example/meta?token=secret")
                .catch((e: unknown) => e);

            expect(error).toBeInstanceOf(BadRequestException);
            expect((error as Error).message).toBe(
                "The metadata could not be loaded. Check that the URL uses HTTPS, is allowed by the outbound URL policy, answers with JSON or a JWT, and does not redirect to another origin. The server log has the reason.",
            );
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining("https://issuer.example/meta: "),
            );
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
            expect(warn).not.toHaveBeenCalledWith(
                expect.stringContaining("secret"),
            );
            warn.mockRestore();
        },
    );

    it.each([
        ["https://issuer.example/tenant", "https://issuer.example/tenant"],
        ["https://issuer.example/tenant/", "https://issuer.example/tenant"],
        ["https://issuer.example", "https://issuer.example/"],
        [
            "https://issuer.example/.well-known/openid-credential-issuer/tenant",
            "https://issuer.example/tenant",
        ],
        [
            "https://issuer.example/issuers/tenant%201",
            "https://issuer.example/issuers/tenant 1",
        ],
    ])("takes the request %s as issuer %s", (requested, issuer) => {
        expect(service.isRequestedIssuer(requested, issuer)).toBe(true);
    });

    it.each([
        ["https://issuer.example/tenant", "https://other.example/tenant"],
        ["https://issuer.example/tenant", "https://issuer.example/other"],
        ["https://issuer.example/tenant", "http://issuer.example/tenant"],
        ["https://issuer.example/tenant", "https://a@issuer.example/tenant"],
        ["https://issuer.example/tenant", "https://issuer.example/tenant?a=b"],
        ["https://issuer.example/tenant", "tenant"],
    ])("does not take the request %s as issuer %s", (requested, issuer) => {
        expect(service.isRequestedIssuer(requested, issuer)).toBe(false);
    });

    it("rejects userinfo in URLs before any request", async () => {
        await expect(
            service.fetch("https://user:pass@issuer.example/meta"),
        ).rejects.toThrow("userinfo");
        expect(outbound.getFollowingRedirects).not.toHaveBeenCalled();
    });
});
