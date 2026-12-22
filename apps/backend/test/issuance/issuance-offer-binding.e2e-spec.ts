import { INestApplication } from "@nestjs/common";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { SessionStore } from "../../src/session/application/session-store.js";
import { SessionStatus } from "../../src/session/domain/session-state.js";
import { setupIssuanceTestApp } from "../utils.js";

const UPSTREAM = "http://mock-keycloak:8080/realms/test";
const CONFIG_ID = "pid-no-key";
const REDIRECT_URI = "http://127.0.0.1:3000/callback";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
/** The mandatory claims of CONFIG_ID, with a name no configured default has. */
const NAME = { given_name: "OFFERED", family_name: "HOLDER" };
const CLAIMS = {
    ...NAME,
    age_birth_year: 1964,
    age_in_years: 61,
    birthdate: "1964-08-12",
    issuing_authority: "DE",
    issuing_country: "DE",
    nationalities: ["DE"],
    source_document_type: "id_card",
};

/** The authorization endpoints of each server: where a wallet redeems an offer. */
const SERVERS = {
    eudiplo: "/issuers/root/authorize",
    "chained-auth": "/issuers/root/chained-as",
    "vp-as": "/issuers/root/authorization-servers/vp-as",
} as const;
type ServerId = keyof typeof SERVERS;
const SERVER_IDS = Object.keys(SERVERS) as ServerId[];

/**
 * With several authorization servers enabled, an offer is redeemed only with
 * the grant and at the server it was created for. Its wallet reference is in
 * the offer URI, so whoever sees the URI can send it to any server.
 */
describe("Issuance - offers are bound to their grant and server", () => {
    let app: INestApplication<App>;
    let authToken: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        const common = {
            walletAttestationRequired: false,
            requireDPoP: false,
        };
        await manage("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                { id: "eudiplo", type: "built-in", ...common },
                {
                    id: "chained-auth",
                    type: "chained",
                    upstream: {
                        issuer: UPSTREAM,
                        clientId: "eudiplo",
                        clientSecret: "secret",
                        scopes: ["openid"],
                    },
                    ...common,
                },
                {
                    id: "vp-as",
                    type: "oid4vp",
                    presentationConfigId: "pid",
                    ...common,
                },
            ],
        }).expect(201);
    });

    beforeEach(() => {
        nock.cleanAll();
        const idToken = [{ alg: "none" }, { iss: UPSTREAM, sub: "attacker" }]
            .map((part) =>
                Buffer.from(JSON.stringify(part)).toString("base64url"),
            )
            .join(".");
        nock(UPSTREAM)
            .get("/.well-known/openid-configuration")
            .reply(200, {
                issuer: UPSTREAM,
                authorization_endpoint: `${UPSTREAM}/auth`,
                token_endpoint: `${UPSTREAM}/token`,
                jwks_uri: `${UPSTREAM}/certs`,
                response_types_supported: ["code"],
            })
            .persist()
            .post("/token")
            .reply(200, {
                access_token: "upstream-access-token",
                token_type: "Bearer",
                expires_in: 3600,
                id_token: `${idToken}.`,
            })
            .persist();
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

    /** Creates an offer and returns the wallet reference in its URI. */
    async function offer(body: object): Promise<string> {
        const { body: created } = await manage("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: [CONFIG_ID],
            credentialClaims: {
                [CONFIG_ID]: { type: "inline", claims: CLAIMS },
            },
            ...body,
        }).expect(201);
        const uri = new URL(created.uri).searchParams.get(
            "credential_offer_uri",
        )!;
        return uri.split("/").at(-1)!;
    }

    const par = (server: ServerId, issuer_state: string) =>
        post(`${SERVERS[server]}/par`, {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: REDIRECT_URI,
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            issuer_state,
        });

    /** Runs the authorization of a server to its code, with the login or presentation done. */
    async function authorizationCode(server: ServerId, requestUri: string) {
        const path = SERVERS[server];
        const url = server === "eudiplo" ? path : `${path}/authorize`;
        let response = await get(url).query({
            client_id: "test-wallet",
            request_uri: requestUri,
        });
        if (server === "chained-auth") {
            response = await get(`${path}/callback`).query({
                code: "upstream-code",
                state: new URL(response.headers.location).searchParams.get(
                    "state",
                ),
            });
        } else if (server === "vp-as") {
            // Stands in for the wallet's verified presentation.
            const verifierSession = requestUri.split(":").at(-1)!;
            await app
                .get(SessionStore)
                .updateForTenant("root", verifierSession, {
                    status: SessionStatus.Completed,
                    responseCode: "vp-response-code",
                    credentials: [
                        { id: "pid", values: [{ given_name: "ATTACKER" }] },
                    ] as any,
                });
            response = await get(`${path}/vp-callback`).query({
                cas: verifierSession,
                response_code: "vp-response-code",
            });
        }
        expect(response.status).toBe(302);
        return new URL(response.headers.location).searchParams.get("code")!;
    }

    async function requestCredential(accessToken: string) {
        const nonce = await post("/issuers/root/vci/nonce").expect(200);
        const key = await generateKeyPair("ES256", { extractable: true });
        const proof = await new SignJWT({ nonce: nonce.body.c_nonce })
            .setProtectedHeader({
                alg: "ES256",
                typ: "openid4vci-proof+jwt",
                jwk: await exportJWK(key.publicKey),
            })
            .setAudience("http://localhost:3000/issuers/root")
            .setIssuedAt()
            .sign(key.privateKey);
        return post("/issuers/root/vci/credential", {
            credential_configuration_id: CONFIG_ID,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${accessToken}`);
    }

    /**
     * Redeems an offer at a server up to the credential. Returns the error of
     * the refused authorization request, or what the wallet got.
     */
    async function redeem(server: ServerId, walletReference: string) {
        const pushed = await par(server, walletReference);
        if (pushed.status !== 201)
            return { status: pushed.status, refused: pushed.body };
        const code = await authorizationCode(server, pushed.body.request_uri);
        const token = await post(`${SERVERS[server]}/token`, {
            grant_type: "authorization_code",
            client_id: "test-wallet",
            code,
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        });
        if (token.status !== 200) return { token: token.body };
        const issued = await requestCredential(token.body.access_token);
        const credential = issued.body.credentials?.[0]?.credential;
        if (!credential) return { credentialError: issued.body };
        const disclosures = (credential as string)
            .split("~")
            .slice(1, -1)
            .map((part) =>
                JSON.parse(Buffer.from(part, "base64url").toString()),
            )
            .map(([, name, value]) => [name, value]);
        return {
            issued: {
                ...decodeJwt(credential.split("~")[0]),
                ...Object.fromEntries(disclosures),
            },
        };
    }

    const refused = {
        status: 400,
        refused: {
            error: "invalid_request",
            error_description: "Invalid issuer_state",
        },
    };

    test.each(SERVER_IDS)(
        "a pre-authorized offer is not redeemed without its transaction code at %s",
        async (server) => {
            const walletReference = await offer({
                flow: "pre_authorized_code",
                tx_code: "1234",
            });
            expect(await redeem(server, walletReference)).toMatchObject(
                refused,
            );
        },
    );

    test.each(
        SERVER_IDS.flatMap((named) => SERVER_IDS.map((used) => [named, used])),
    )("an offer for %s, redeemed at %s", async (named, used) => {
        const walletReference = await offer({
            flow: "authorization_code",
            authorization_server: named,
        });
        expect(await redeem(used, walletReference)).toMatchObject(
            named === used ? { issued: NAME } : refused,
        );
    });

    test("an offer that names no server is redeemed at the first one only", async () => {
        const create = () => offer({ flow: "authorization_code" });
        expect(await redeem("eudiplo", await create())).toMatchObject({
            issued: NAME,
        });
        expect(await redeem("chained-auth", await create())).toMatchObject(
            refused,
        );
    });

    test("the interactive endpoint redeems only offers of the built-in server", async () => {
        const start = async (body: object) => {
            const { body: answer } = await post(
                "/issuers/root/authorize/interactive",
                {
                    response_type: "code",
                    client_id: "test-wallet",
                    code_challenge: CODE_CHALLENGE,
                    code_challenge_method: "S256",
                    interaction_types_supported: "redirect_to_web",
                    issuer_state: await offer(body),
                },
            );
            return answer;
        };
        const flow = "authorization_code";
        expect(
            await start({ flow, authorization_server: "eudiplo" }),
        ).toMatchObject({ status: "require_interaction" });
        for (const other of ["chained-auth", "vp-as"])
            expect(
                await start({ flow, authorization_server: other }),
            ).toMatchObject({
                error: "invalid_request",
                error_description: "Invalid issuer_state",
            });
        expect(
            await start({ flow: "pre_authorized_code", tx_code: "1234" }),
        ).toMatchObject({
            error: "invalid_request",
            error_description: "Invalid issuer_state",
        });
    });
});
