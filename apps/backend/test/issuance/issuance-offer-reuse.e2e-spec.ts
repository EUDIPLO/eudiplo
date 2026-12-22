import type { INestApplication } from "@nestjs/common";
import { createDpopHeadersForRequest } from "@openid4vc/oauth2";
import type { Jwk } from "@owf/jose";
import {
    calculateJwkThumbprint,
    decodeJwt,
    exportJWK,
    generateKeyPair,
    SignJWT,
} from "jose";
import nock from "nock";
import request from "supertest";
import type { App } from "supertest/types";
import { DataSource } from "typeorm";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    onTestFinished,
    test,
    vi,
} from "vitest";
import { InteractiveAuthSessionEntity } from "../../src/issuer/issuance/oid4vci/entities/interactive-auth-session.entity.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import { SessionStatus } from "../../src/session/domain/session-state.js";
import {
    callbacks,
    getSignJwsCallback,
    setupIssuanceTestApp,
} from "../utils.js";

const UPSTREAM = "http://mock-keycloak:8080/realms/test";
const PROVIDER = "http://claims.example:8788";
const CONFIG_ID = "pid-no-key";
const REDIRECT_URI = "http://127.0.0.1:3000/callback";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const PKCE = {
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
};

const PEOPLE = ["ALICE", "MALLORY"];

const BUILT_IN = "/issuers/root/authorize";
/** The servers that identify the person, by a login or a presentation. */
const HOSTED = {
    "chained-auth": "/issuers/root/chained-as",
    "vp-as": "/issuers/root/authorization-servers/vp-as",
} as const;
type HostedServer = keyof typeof HOSTED;
const HOSTED_SERVERS = Object.keys(HOSTED) as HostedServer[];

/**
 * An offer gives one wallet its credentials. Whoever knows the offer URI can
 * start an authorization of their own with its `issuer_state`: neither that
 * nor a second login may change what the wallet that redeemed it gets.
 */
describe("Issuance - an offer is redeemed once", () => {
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
        await manage("/issuer/attribute-providers", {
            id: "people",
            name: "People",
            url: `${PROVIDER}/claims`,
            auth: { type: "none" },
        }).expect(201);
    });

    beforeEach(() => {
        nock.cleanAll();
        nock(UPSTREAM)
            .get("/.well-known/openid-configuration")
            .reply(200, {
                issuer: UPSTREAM,
                authorization_endpoint: `${UPSTREAM}/auth`,
                token_endpoint: `${UPSTREAM}/token`,
                jwks_uri: `${UPSTREAM}/certs`,
                response_types_supported: ["code"],
            })
            .persist();
        for (const person of PEOPLE) {
            // The upstream code names the person who logged in.
            const idToken = [{ alg: "none" }, { iss: UPSTREAM, sub: person }]
                .map((part) =>
                    Buffer.from(JSON.stringify(part)).toString("base64url"),
                )
                .join(".");
            nock(UPSTREAM)
                .post("/token", ({ code }) => code === person)
                .reply(200, {
                    access_token: "upstream-access-token",
                    token_type: "Bearer",
                    expires_in: 3600,
                    id_token: `${idToken}.`,
                })
                .persist();
            // Answers with the claims of the person it is asked about.
            nock(PROVIDER)
                .post(
                    "/claims",
                    ({ credentials, identity }) =>
                        (credentials?.[0]?.values[0].given_name ??
                            identity?.sub) === person,
                )
                .reply(200, { [CONFIG_ID]: claimsOf(person) })
                .persist();
        }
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

    const claimsOf = (person: string) => ({
        given_name: person,
        family_name: "HOLDER",
        age_birth_year: 1964,
        age_in_years: 61,
        birthdate: "1964-08-12",
        issuing_authority: "DE",
        issuing_country: "DE",
        nationalities: ["DE"],
        source_document_type: "id_card",
    });

    /** Creates an offer whose claims come from the attribute provider. */
    async function offer(server: string, ...further: string[]) {
        const { body } = await manage("/issuer/offer", {
            response_type: "uri",
            flow: "authorization_code",
            authorization_server: server,
            credentialConfigurationIds: [CONFIG_ID, ...further],
            credentialClaims: {
                [CONFIG_ID]: {
                    type: "attributeProvider",
                    attributeProviderId: "people",
                },
            },
        }).expect(201);
        const uri = new URL(body.uri).searchParams.get("credential_offer_uri")!;
        return {
            issuerState: uri.split("/").at(-1)!,
            session: body.session as string,
        };
    }

    const par = (path: string, issuerState: string, extra: object = {}) =>
        post(`${path}/par`, {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: REDIRECT_URI,
            issuer_state: issuerState,
            ...PKCE,
            ...extra,
        });

    const redirectCode = (location: string) =>
        new URL(location).searchParams.get("code")!;

    const presentedBy = (person: string) =>
        [{ id: "pid", values: [{ given_name: person }] }] as any;

    /** `person` logs in, or presents a credential, for the offer: returns the code. */
    async function authorize(
        server: HostedServer,
        issuerState: string,
        person: string,
    ): Promise<string> {
        const path = HOSTED[server];
        const pushed = await par(path, issuerState).expect(201);
        const requestUri: string = pushed.body.request_uri;
        const login = await get(`${path}/authorize`).query({
            client_id: "test-wallet",
            request_uri: requestUri,
        });
        if (server === "chained-auth") {
            const callback = await get(`${path}/callback`)
                .query({
                    code: person,
                    state: new URL(login.headers.location).searchParams.get(
                        "state",
                    ),
                })
                .expect(302);
            return redirectCode(callback.headers.location);
        }
        // Stands in for the person's verified presentation.
        const verifierSession = requestUri.split(":").at(-1)!;
        await app.get(SessionStore).updateForTenant("root", verifierSession, {
            status: SessionStatus.Completed,
            responseCode: "vp-response-code",
            credentials: presentedBy(person),
        });
        const callback = await get(`${path}/vp-callback`)
            .query({ cas: verifierSession, response_code: "vp-response-code" })
            .expect(302);
        return redirectCode(callback.headers.location);
    }

    const redeemCode = (path: string, code: string) =>
        post(`${path}/token`, {
            grant_type: "authorization_code",
            client_id: "test-wallet",
            code,
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        });

    const refresh = (path: string, refreshToken: string) =>
        post(`${path}/token`, {
            grant_type: "refresh_token",
            client_id: "test-wallet",
            refresh_token: refreshToken,
        });

    /** The person a credential issued for the access token is about. */
    async function issuedTo(accessToken: string): Promise<unknown> {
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
        const { body } = await post("/issuers/root/vci/credential", {
            credential_configuration_id: CONFIG_ID,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${accessToken}`);
        const credential: string | undefined =
            body.credentials?.[0]?.credential;
        if (!credential) return body;
        const [jwt, ...parts] = credential.split("~");
        const disclosed = parts
            .filter(Boolean)
            .map((part) =>
                JSON.parse(Buffer.from(part, "base64url").toString()),
            )
            .find(([, name]) => name === "given_name");
        return disclosed?.[2] ?? decodeJwt(jwt).given_name;
    }

    const alreadyUsed = (error: string) => ({
        error,
        error_description: "The credential offer has already been used",
    });

    describe.each(HOSTED_SERVERS)("at %s", (server) => {
        const path = HOSTED[server];

        test.each(PEOPLE.map((person, index) => ({ person, index })))(
            "of two people who logged in, $person redeems first and is the only one to get a token",
            async ({ person, index }) => {
                const { issuerState } = await offer(server);
                const codes: string[] = [];
                for (const each of PEOPLE)
                    codes.push(await authorize(server, issuerState, each));

                const token = await redeemCode(path, codes[index]).expect(200);
                const late = await redeemCode(path, codes[1 - index]);

                expect(await issuedTo(token.body.access_token)).toBe(person);
                expect(late.status).toBe(400);
                expect(late.body).toMatchObject(alreadyUsed("invalid_grant"));
            },
        );

        test("concurrent token requests for one offer give one token", async () => {
            const { issuerState } = await offer(server);
            const codes = [
                await authorize(server, issuerState, "ALICE"),
                await authorize(server, issuerState, "MALLORY"),
            ];
            // Both requests see an open offer before either redeems it.
            const sessions = app.get(SessionStore);
            const update = sessions.updateIfUnconsumed.bind(sessions);
            let waiting = 0;
            let bothArrived!: () => void;
            const barrier = new Promise<void>((resolve) => {
                bothArrived = resolve;
            });
            const spy = vi
                .spyOn(sessions, "updateIfUnconsumed")
                .mockImplementation(async (...args) => {
                    if (++waiting === 2) bothArrived();
                    await barrier;
                    return update(...args);
                });
            onTestFinished(() => spy.mockRestore());
            const answers = await Promise.all(
                codes.map((code) => redeemCode(path, code)),
            );
            expect(answers.map(({ status }) => status).sort()).toEqual([
                200, 400,
            ]);
            const winner = answers.findIndex(({ status }) => status === 200);
            expect(await issuedTo(answers[winner].body.access_token)).toBe(
                PEOPLE[winner],
            );
        });

        test("nobody can log in for an offer that was redeemed", async () => {
            const { issuerState } = await offer(server);
            const code = await authorize(server, issuerState, "ALICE");
            const token = await redeemCode(path, code).expect(200);

            const pushed = await par(path, issuerState);
            expect(pushed.status).toBe(400);
            expect(pushed.body).toMatchObject({
                error: "invalid_request",
                error_description: "Invalid issuer_state",
            });
            expect(await issuedTo(token.body.access_token)).toBe("ALICE");
        });

        test("a wallet that restarts its authorization still gets its credential, also after a refresh", async () => {
            const { issuerState } = await offer(server);
            await par(path, issuerState).expect(201);
            await authorize(server, issuerState, "ALICE");
            const code = await authorize(server, issuerState, "ALICE");
            const token = await redeemCode(path, code).expect(200);
            const refreshed = await refresh(
                path,
                token.body.refresh_token,
            ).expect(200);
            // The refresh replaced the token ID the session keeps, but the
            // first access token stays valid.
            expect(await issuedTo(token.body.access_token)).toBe("ALICE");
            expect(await issuedTo(refreshed.body.access_token)).toBe("ALICE");
        });

        test("an offer cancelled during the login gives no token", async () => {
            const { issuerState, session } = await offer(server);
            const code = await authorize(server, issuerState, "ALICE");
            await manage(`/session/${session}/cancel`, {}).expect(204);
            const token = await redeemCode(path, code);
            expect(token.status).toBe(400);
            expect(token.body).toMatchObject({ error: "invalid_grant" });
        });

        test("a redeemed offer can no longer be cancelled, and still gives its credential", async () => {
            const { issuerState, session } = await offer(server);
            const code = await authorize(server, issuerState, "ALICE");
            const token = await redeemCode(path, code).expect(200);
            await manage(`/session/${session}/cancel`, {}).expect(409);
            expect(await issuedTo(token.body.access_token)).toBe("ALICE");
        });
    });

    test("two tokens the chained server issued for one offer before it was redeemed only once keep their own person", async () => {
        const path = HOSTED["chained-auth"];
        const { issuerState, session } = await offer("chained-auth");
        const tokens: string[] = [];
        const codes: string[] = [];
        for (const person of PEOPLE)
            codes.push(await authorize("chained-auth", issuerState, person));
        for (const code of codes) {
            const { body } = await redeemCode(path, code).expect(200);
            tokens.push(body.access_token);
            // As sessions were left before the token endpoint marked them.
            await app
                .get(SessionStore)
                .updateForTenant("root", session, { consumed: false });
        }
        for (const [index, person] of PEOPLE.entries())
            expect(await issuedTo(tokens[index])).toBe(person);
    });

    describe("at the built-in server", () => {
        const TOKEN_URL = `http://localhost:3000${BUILT_IN}/token`;

        async function dpopKey() {
            const { privateKey, publicKey } = await generateKeyPair("ES256", {
                extractable: true,
            });
            const publicJwk = (await exportJWK(publicKey)) as Jwk;
            const privateJwk = (await exportJWK(privateKey)) as Jwk;
            return {
                jkt: await calculateJwkThumbprint(publicJwk as any),
                proof: async () =>
                    (
                        await createDpopHeadersForRequest({
                            request: { method: "POST", url: TOKEN_URL },
                            signer: {
                                method: "jwk",
                                alg: "ES256",
                                publicJwk,
                            },
                            callbacks: {
                                ...callbacks,
                                signJws: getSignJwsCallback([privateJwk]),
                            },
                        })
                    ).DPoP,
            };
        }

        /** The holder redeems an offer with a DPoP key. */
        async function redeemed() {
            const { issuerState } = await offer("eudiplo");
            const holder = await dpopKey();
            const pushed = await par(BUILT_IN, issuerState).expect(201);
            const redirect = await get(BUILT_IN)
                .query({
                    client_id: "test-wallet",
                    request_uri: pushed.body.request_uri,
                })
                .expect(302);
            const token = await redeemCode(
                BUILT_IN,
                redirectCode(redirect.headers.location),
            )
                .set("DPoP", await holder.proof())
                .expect(200);
            return {
                issuerState,
                holder,
                refreshToken: token.body.refresh_token as string,
            };
        }

        test("a pushed request for a redeemed offer neither breaks its refresh token nor rebinds it", async () => {
            const { issuerState, holder, refreshToken } = await redeemed();
            const attacker = await dpopKey();

            const pushed = await par(BUILT_IN, issuerState, {
                client_id: "attacker",
                dpop_jkt: attacker.jkt,
            });

            const stolen = await post(`${BUILT_IN}/token`, {
                grant_type: "refresh_token",
                client_id: "attacker",
                refresh_token: refreshToken,
            }).set("DPoP", await attacker.proof());
            const own = await refresh(BUILT_IN, refreshToken).set(
                "DPoP",
                await holder.proof(),
            );
            expect({
                pushed: pushed.status,
                stolen: stolen.status,
                own: own.status,
            }).toEqual({ pushed: 400, stolen: 400, own: 200 });
            expect(pushed.body).toMatchObject(alreadyUsed("invalid_request"));
        });

        const interactive = (body: object) =>
            post(`${BUILT_IN}/interactive`, body);
        const start = (issuerState: string) =>
            interactive({
                response_type: "code",
                client_id: "test-wallet",
                interaction_types_supported: "redirect_to_web",
                issuer_state: issuerState,
                ...PKCE,
            });

        test("a request_uri used again after the offer was redeemed is refused as such", async () => {
            const { issuerState } = await offer("eudiplo");
            const pushed = await par(BUILT_IN, issuerState).expect(201);
            const open = () =>
                get(BUILT_IN).query({
                    client_id: "test-wallet",
                    request_uri: pushed.body.request_uri,
                });
            const first = await open();
            await redeemCode(
                BUILT_IN,
                redirectCode(first.headers.location),
            ).expect(200);

            const again = await open();

            const answer = new URL(again.headers.location).searchParams;
            expect(answer.get("error")).toBe("invalid_request_uri");
            expect(answer.get("code")).toBeNull();
        });

        test("the interactive endpoint refuses a redeemed offer", async () => {
            const { issuerState } = await redeemed();
            const { body } = await start(issuerState);
            expect(body).toMatchObject(alreadyUsed("invalid_request"));
        });

        test("an interactive authorization started before the offer was redeemed cannot finish", async () => {
            const { issuerState, session } = await offer("eudiplo");
            const interrupted = await start(issuerState).expect(200);
            const authSession: string = interrupted.body.auth_session;

            const pushed = await par(BUILT_IN, issuerState).expect(201);
            const redirect = await get(BUILT_IN).query({
                client_id: "test-wallet",
                request_uri: pushed.body.request_uri,
            });
            const token = await redeemCode(
                BUILT_IN,
                redirectCode(redirect.headers.location),
            ).expect(200);
            const stored = () =>
                app.get(SessionStore).getForTenant("root", session);
            const before = (await stored()).auth_queries;

            await manage(
                `${BUILT_IN}/interactive/complete-web-auth/${authSession}`,
                {},
            );
            const finished = await interactive({
                auth_session: authSession,
                code_verifier: CODE_VERIFIER,
            });

            expect(finished.body).toMatchObject(alreadyUsed("invalid_request"));
            expect((await stored()).auth_queries).toEqual(before);
            await refresh(BUILT_IN, token.body.refresh_token).expect(200);
        });

        describe("with a presentation and then a web step", () => {
            const actions = (iaeActions: object[] | null) =>
                request(app.getHttpServer())
                    .patch(`/issuer/credentials/${CONFIG_ID}`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ iaeActions })
                    .expect(200);

            beforeAll(async () => {
                await actions([
                    {
                        type: "openid4vp_presentation",
                        presentationConfigId: "pid",
                    },
                    {
                        type: "redirect_to_web",
                        url: "https://issuer.example/register",
                    },
                ]);
            });
            afterAll(async () => {
                await actions(null);
            });

            /** `person` presents a credential, then stops before the web step. */
            async function present(issuerState: string, person: string) {
                const started = await interactive({
                    response_type: "code",
                    client_id: "test-wallet",
                    interaction_types_supported:
                        "openid4vp_presentation,redirect_to_web",
                    issuer_state: issuerState,
                    ...PKCE,
                }).expect(200);
                const authSession: string = started.body.auth_session;
                const { presentationSessionId } = await app
                    .get(DataSource)
                    .getRepository(InteractiveAuthSessionEntity)
                    .findOneByOrFail({ authSession });
                // Stands in for the person's verified presentation.
                await app
                    .get(SessionStore)
                    .updateForTenant("root", presentationSessionId!, {
                        status: SessionStatus.Completed,
                        credentials: presentedBy(person),
                    });
                const next = await interactive({
                    auth_session: authSession,
                    openid4vp_response: '{"response":"jwe"}',
                }).expect(200);
                expect(next.body.type).toBe("redirect_to_web");
                return authSession;
            }

            async function finish(authSession: string): Promise<string> {
                await manage(
                    `${BUILT_IN}/interactive/complete-web-auth/${authSession}`,
                    {},
                );
                const { body } = await interactive({
                    auth_session: authSession,
                    code_verifier: CODE_VERIFIER,
                }).expect(200);
                return body.code;
            }

            const stored = (session: string) =>
                app.get(SessionStore).getForTenant("root", session);

            test("a person gets their own claims when another one presents for the offer meanwhile", async () => {
                const { issuerState, session } = await offer("eudiplo");
                const alice = await present(issuerState, "ALICE");
                await present(issuerState, "MALLORY");

                const code = await finish(alice);
                const token = await redeemCode(BUILT_IN, code).expect(200);

                expect(await issuedTo(token.body.access_token)).toBe("ALICE");
                expect(await stored(session)).toMatchObject({
                    completedPresentationConfigIds: ["pid"],
                });
            });

            test.each([
                ["stopped after it", false],
                ["got a code", true],
            ])(
                "a pushed request does not redeem the offer with the presentation of a person who %s",
                async (_, finished) => {
                    // The pushed request is for the configuration without steps.
                    const { issuerState, session } = await offer(
                        "eudiplo",
                        "pid-mdoc-no-key",
                    );
                    const alice = await present(issuerState, "ALICE");
                    if (finished) await finish(alice);

                    const pushed = await par(BUILT_IN, issuerState, {
                        authorization_details: JSON.stringify([
                            {
                                type: "openid_credential",
                                credential_configuration_id: "pid-mdoc-no-key",
                            },
                        ]),
                    }).expect(201);
                    const redirect = await get(BUILT_IN).query({
                        client_id: "test-wallet",
                        request_uri: pushed.body.request_uri,
                    });
                    await redeemCode(
                        BUILT_IN,
                        redirectCode(redirect.headers.location),
                    ).expect(200);

                    const { credentials, completedPresentationConfigIds } =
                        await stored(session);
                    expect(credentials ?? null).toBeNull();
                    expect(completedPresentationConfigIds ?? null).toBeNull();
                },
            );

            test("a presentation that arrives while the code is redeemed changes nothing", async () => {
                const { issuerState } = await offer("eudiplo");
                const code = await finish(await present(issuerState, "ALICE"));
                const sessions = app.get(SessionStore);
                const update = sessions.updateIfUnconsumed.bind(sessions);
                const spy = vi
                    .spyOn(sessions, "updateIfUnconsumed")
                    .mockImplementationOnce(
                        async (tenantId, id, redemption) => {
                            await update(tenantId, id, {
                                credentials: presentedBy("MALLORY"),
                            });
                            return update(tenantId, id, redemption);
                        },
                    );
                onTestFinished(() => spy.mockRestore());

                const token = await redeemCode(BUILT_IN, code).expect(200);

                expect(await issuedTo(token.body.access_token)).toBe("ALICE");
            });
        });
    });
});
