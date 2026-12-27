import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWK, jwtVerify, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboundUrlPolicyService } from "../../../../../../webhook/outbound-url-policy.service.js";
import { HttpOidcKeyResolver } from "./http-oidc-key-resolver.js";

async function signingKey(kid: string) {
    const { privateKey, publicKey } = await generateKeyPair("ES256");
    return {
        jwk: { ...(await exportJWK(publicKey)), kid } as JWK,
        token: await new SignJWT({ sub: kid })
            .setProtectedHeader({ alg: "ES256", kid })
            .sign(privateKey),
    };
}

/** Real requests against a local upstream provider. */
describe("HttpOidcKeyResolver", () => {
    let server: Server;
    let origin: string;
    let published: JWK[];
    let requests: string[];

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        requests = [];
        server = createServer((request, response) => {
            requests.push(request.url ?? "");
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ keys: published }));
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        vi.useRealTimers();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const resolver = (config: Record<string, boolean>) =>
        new HttpOidcKeyResolver(
            new OutboundUrlPolicyService({
                get: vi.fn(
                    (key: string, fallback?: unknown) =>
                        config[key] ?? fallback,
                ),
            } as never),
        );
    const permissive = () =>
        resolver({
            OUTBOUND_URL_ALLOW_HTTP: true,
            OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: true,
        });

    it("fetches the keys under the outbound URL policy", async () => {
        const { jwk, token } = await signingKey("key-1");
        published = [jwk];
        const verify = (keys: HttpOidcKeyResolver) =>
            jwtVerify(token, keys.keysAt(`${origin}/jwks`));

        await expect(verify(resolver({}))).rejects.toThrow("must use HTTPS");
        await expect(
            verify(resolver({ OUTBOUND_URL_ALLOW_HTTP: true })),
        ).rejects.toThrow("private or loopback IP");
        expect(requests).toEqual([]);

        await expect(verify(permissive())).resolves.toMatchObject({
            payload: { sub: "key-1" },
        });
    });

    it("finds a rotated key, and does not ask again for every unknown one", async () => {
        const first = await signingKey("key-1");
        const second = await signingKey("key-2");
        const unknown = await signingKey("key-3");
        const keys = permissive();
        const verify = (token: string) =>
            jwtVerify(token, keys.keysAt(`${origin}/jwks`));

        published = [first.jwk];
        await verify(first.token);
        await verify(first.token);
        expect(requests).toHaveLength(1);

        published = [first.jwk, second.jwk];
        vi.advanceTimersByTime(31_000);
        await verify(second.token);
        await verify(first.token);
        expect(requests).toHaveLength(2);

        await expect(verify(unknown.token)).rejects.toThrow(
            "no applicable key",
        );
        expect(requests).toHaveLength(2);
    });

    it("drops a withdrawn key with the next set", async () => {
        const first = await signingKey("key-1");
        const keys = permissive();
        const verify = () =>
            jwtVerify(first.token, keys.keysAt(`${origin}/jwks`));
        published = [first.jwk];
        await verify();

        published = [(await signingKey("key-2")).jwk];
        vi.advanceTimersByTime(10 * 60_000 + 1);

        await expect(verify()).rejects.toThrow("no applicable key");
    });

    it("keeps a limited number of key sets", () => {
        const keys = permissive();
        const first = keys.keysAt(`${origin}/0`);
        expect(keys.keysAt(`${origin}/0`)).toBe(first);

        for (let i = 1; i <= 100; i++) keys.keysAt(`${origin}/${i}`);

        expect(keys.keysAt(`${origin}/0`)).not.toBe(first);
    });
});
