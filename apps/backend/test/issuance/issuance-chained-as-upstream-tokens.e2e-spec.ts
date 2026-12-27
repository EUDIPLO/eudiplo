import type { INestApplication } from "@nestjs/common";
import { decodeJwt, type JWTPayload } from "jose";
import nock from "nock";
import request from "supertest";
import type { App } from "supertest/types";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { ChainedAsService } from "../../src/issuer/issuance/oid4vci/authorization/chained-as/chained-as.service.js";
import { setupIssuanceTestApp } from "../utils.js";
import { UpstreamOidcProvider } from "./upstream-oidc-provider.js";

// Read when the configuration module is imported.
vi.hoisted(() => {
    process.env.LOG_ENABLE_SESSION_LOGGER = "true";
    process.env.LOG_SESSION_STORE = "all";
});

const UPSTREAM = "http://mock-keycloak:8080/realms/test";
const CLIENT_ID = "eudiplo";
const CONFIG_ID = "pid-no-key";
const CHAINED = "/issuers/root/chained-as";
const REDIRECT_URI = "http://wallet.example.com/callback";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** The wallet's view of a refusal: OAuth error parameters without a reason. */
const REFUSED = {
    error: "server_error",
    error_description:
        "The sign-in at the upstream provider could not be verified",
    state: "wallet-state",
};

/** What the chained authorization server accepts as an upstream sign-in. */
describe("Issuance - tokens of the chained server's upstream provider", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let upstream: UpstreamOidcProvider;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        upstream = await UpstreamOidcProvider.create(UPSTREAM, CLIENT_ID);
        upstream.watch(app.getHttpServer());
        await manage("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                {
                    id: "chained-auth",
                    type: "chained",
                    upstream: {
                        issuer: UPSTREAM,
                        clientId: CLIENT_ID,
                        clientSecret: "secret",
                        scopes: ["openid"],
                    },
                    walletAttestationRequired: false,
                    requireDPoP: false,
                },
            ],
        }).expect(201);
    });

    beforeEach(() => {
        nock.cleanAll();
        app.get(ChainedAsService).clearDiscoveryCache();
    });

    afterAll(async () => {
        nock.cleanAll();
        await app?.close();
    });

    const get = (path: string) =>
        request(app.getHttpServer()).get(path).trustLocalhost().redirects(0);
    const post = (path: string, body: object = {}) =>
        request(app.getHttpServer()).post(path).trustLocalhost().send(body);
    const manage = (path: string, body: object) =>
        post(path, body).set("Authorization", `Bearer ${authToken}`);

    /** Creates an offer and sends the browser to the upstream sign-in. */
    async function startSignIn() {
        const { body: offer } = await manage("/issuer/offer", {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds: [CONFIG_ID],
        }).expect(201);
        const uri = new URL(offer.uri).searchParams.get(
            "credential_offer_uri",
        )!;
        const { body: pushed } = await post(`${CHAINED}/par`, {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: REDIRECT_URI,
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            state: "wallet-state",
            issuer_state: uri.split("/").at(-1),
        }).expect(201);
        const { headers } = await get(`${CHAINED}/authorize`)
            .query({
                client_id: "test-wallet",
                request_uri: pushed.request_uri,
            })
            .expect(302);
        return {
            session: offer.session as string,
            location: new URL(headers.location),
        };
    }

    const callback = (location: URL) =>
        get(`${CHAINED}/callback`).query({
            code: "upstream-code",
            state: location.searchParams.get("state"),
        });

    const parametersOf = (location: string) =>
        Object.fromEntries(new URL(location).searchParams);

    /** Messages of a stage in the session log. */
    async function logOf(session: string, stage: string): Promise<string[]> {
        const { body } = await get(`/session/${session}/logs`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        return (body as { stage: string; message: string }[])
            .filter((entry) => entry.stage === stage)
            .map(({ message }) => message);
    }

    /** The refused authorizations; entries are stored in the background. */
    const refusalsOf = (session: string) =>
        vi.waitFor(async () => {
            const refusals = await logOf(session, "authorization_failed");
            expect(refusals).not.toEqual([]);
            return refusals;
        });

    /** Alice signs in, and the provider adds an access token of `claims`. */
    async function identityWith(claims: JWTPayload) {
        upstream.mockMetadata();
        upstream.mockTokens({ sub: "alice" }, { accessToken: claims });
        const { session, location } = await startSignIn();
        const { headers } = await callback(location).expect(302);
        const { body } = await post(`${CHAINED}/token`, {
            grant_type: "authorization_code",
            code: parametersOf(headers.location).code,
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        }).expect(200);
        return {
            identity: await app
                .get(ChainedAsService)
                .getUpstreamIdentity(
                    "root",
                    session,
                    decodeJwt(body.access_token),
                ),
            notes: () => logOf(session, "check"),
        };
    }

    test("takes the identity from the verified ID token", async () => {
        upstream.mockMetadata();
        upstream.mockTokens({ sub: "alice" });
        const { location } = await startSignIn();

        const { headers } = await callback(location).expect(302);
        const { body } = await post(`${CHAINED}/token`, {
            grant_type: "authorization_code",
            code: parametersOf(headers.location).code,
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        }).expect(200);

        expect(decodeJwt(body.access_token)).toMatchObject({
            upstream_iss: UPSTREAM,
            upstream_sub: "alice",
        });
    });

    test("ends the authorization for the ID token of another sign-in", async () => {
        upstream.mockMetadata();
        upstream.mockTokens({ sub: "alice", nonce: "of-another-sign-in" });
        const { session, location } = await startSignIn();

        const { headers } = await callback(location).expect(302);

        expect(headers.location).toMatch(REDIRECT_URI);
        expect(parametersOf(headers.location)).toEqual(REFUSED);
        await expect(refusalsOf(session)).resolves.toEqual([
            "Sign-in at the upstream provider failed: The ID token belongs to another sign-in (nonce)",
        ]);
        // The sign-in is over: the browser cannot repeat it.
        await callback(location).expect(400);
    });

    test("ends the authorization for an ID token of another key", async () => {
        const other = await UpstreamOidcProvider.create(UPSTREAM, CLIENT_ID);
        other.watch(app.getHttpServer());
        upstream.mockMetadata();
        other.mockTokens({ sub: "alice" });
        const { session, location } = await startSignIn();

        const { headers } = await callback(location).expect(302);

        expect(parametersOf(headers.location)).toEqual(REFUSED);
        await expect(refusalsOf(session)).resolves.toEqual([
            expect.stringContaining("signature verification failed"),
        ]);
    });

    test("adds the claims of a verified upstream access token", async () => {
        const { identity } = await identityWith({
            sub: "alice",
            roles: ["member"],
        });

        expect(identity).toMatchObject({
            sub: "alice",
            token_claims: { sub: "alice", roles: ["member"] },
        });
    });

    test("leaves out the claims of another user's access token, and logs why", async () => {
        const { identity, notes } = await identityWith({
            sub: "bob",
            roles: ["admin"],
        });

        expect(identity?.sub).toBe("alice");
        expect(identity?.token_claims).not.toHaveProperty("roles");
        await vi.waitFor(async () =>
            expect(await notes()).toEqual([
                "Claims of the upstream access token are not used: The access token names another user (sub)",
            ]),
        );
    });

    const OTHER_ISSUER = "http://other.example.org";

    async function expectIssuerRefused(session: string, answer: string) {
        expect(answer).toMatch(REDIRECT_URI);
        expect(parametersOf(answer)).toEqual(REFUSED);
        await expect(refusalsOf(session)).resolves.toEqual([
            `Sign-in at the upstream provider failed: The discovery document names the issuer "${OTHER_ISSUER}", not the configured "${UPSTREAM}"`,
        ]);
    }

    test("sends nobody to a provider whose discovery document names another issuer", async () => {
        upstream.mockMetadata({ issuer: OTHER_ISSUER });

        const { session, location } = await startSignIn();

        await expectIssuerRefused(session, location.toString());
    });

    test("ends the authorization at the callback if the discovery document names another issuer by then", async () => {
        upstream.mockMetadata();
        upstream.mockTokens({ sub: "alice" });
        const { session, location } = await startSignIn();
        nock.cleanAll();
        app.get(ChainedAsService).clearDiscoveryCache();
        upstream.mockMetadata({ issuer: OTHER_ISSUER });

        const { headers } = await callback(location).expect(302);

        await expectIssuerRefused(session, headers.location);
    });
});
