import { createHash, randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    Openid4vciClient,
    type Openid4vciRetrieveCredentialsError,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import {
    decodeJwt,
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
} from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource, type Repository } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainEntity } from "../../src/crypto/key/entities/key-chain.entity.js";
import { AuthenticSourceAuthorizationEntity } from "../../src/issuer/authentic-sources/entities/authentic-source-authorization.entity.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { IssuanceConfig } from "../../src/issuer/configuration/issuance/entities/issuance-config.entity.js";
import { InteractiveAuthSessionEntity } from "../../src/issuer/issuance/oid4vci/entities/interactive-auth-session.entity.js";
import { CreateSession } from "../../src/session/application/create-session.js";
import { SessionStatus } from "../../src/session/domain/session-state.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    issuerStateOf,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

const ASIP = "http://asip.test";
const CLIENT_ID = "eudiplo-test";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const WALLET_REDIRECT = "https://wallet.example/callback";

const sha256 = (value: string) =>
    createHash("sha256").update(value).digest("base64url");

/** An access token the stub server issues, read as a JWT (RFC 9068). */
const accessToken = (familyName: string) =>
    [
        { alg: "none", typ: "at+jwt" },
        { iss: ASIP, family_name: familyName },
    ]
        .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
        .join(".") + ".";
const ACCESS_TOKEN = accessToken("Rossi");

/**
 * Issue #1882: the authentic source authorization step and an ETSI TS
 * 119 478 authentic source as a claim source, against a stub authorization
 * server and authentic source interface provider.
 */
describe("Issuance - ETSI TS 119 478 authentic sources", () => {
    let app: INestApplication<App>;
    let ctx: IssuanceTestContext;
    let tenantId: string;
    let credentialConfigs: Repository<CredentialConfig>;
    let issuanceConfigs: Repository<IssuanceConfig>;
    let authorizations: Repository<AuthenticSourceAuthorizationEntity>;
    let original: Pick<CredentialConfig, "iaeActions" | "claimSources">;

    const sdjwt = new SdJwtVcInstance({ hasher: digest, hashAlg: "sha-256" });
    const api = () => request(app.getHttpServer());

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead],
        });
        app = ctx.app;
        credentialConfigs = app.get(getRepositoryToken(CredentialConfig));
        issuanceConfigs = app.get(getRepositoryToken(IssuanceConfig));
        authorizations = app.get(
            getRepositoryToken(AuthenticSourceAuthorizationEntity),
        );
        const citizen = await credentialConfigs.findOneByOrFail({
            id: "citizen",
        });
        tenantId = citizen.tenantId;
        original = {
            iaeActions: citizen.iaeActions,
            claimSources: citizen.claimSources,
        };
        const keyChain = await app
            .get(DataSource)
            .getRepository(KeyChainEntity)
            .findOneByOrFail({ tenantId, usageType: "access" as never });
        await issuanceConfigs.update(
            { tenantId },
            {
                authenticSources: [
                    {
                        type: "etsi-119478",
                        id: "registry",
                        issuer: ASIP,
                        authorizationEndpoint: `${ASIP}/authorize`,
                        tokenEndpoint: `${ASIP}/token`,
                        pushedAuthorizationRequestEndpoint: `${ASIP}/par`,
                        retrieveEndpoint: `${ASIP}/retrieve`,
                        clientId: CLIENT_ID,
                        keyChainId: keyChain.id,
                        holderBinding: {
                            credentialQueryId: "pid",
                            from: "access_token",
                            fields: [
                                {
                                    presented: ["family_name"],
                                    source: ["family_name"],
                                },
                            ],
                        },
                        attributes: [
                            {
                                path: ["town"],
                                attributeIdentifier: "urn:example:town",
                                member: "value",
                            },
                        ],
                    },
                ] as never,
            },
        );
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            {
                iaeActions: [
                    {
                        type: "authentic_source_authorization",
                        authenticSourceId: "registry",
                    },
                ] as never,
                claimSources: {
                    claims: [
                        {
                            path: ["town"],
                            sources: [{ type: "etsi-119478", id: "registry" }],
                        },
                    ],
                },
            },
        );
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        if (credentialConfigs) {
            await credentialConfigs.update(
                { tenantId, id: "citizen" },
                original as never,
            );
            await issuanceConfigs.update(
                { tenantId },
                { authenticSources: null },
            );
        }
        await app?.close();
    });

    async function offer() {
        const response = await api()
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .send({
                flow: "authorization_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
            })
            .expect(201);
        return response.body as { uri: string; session: string };
    }

    /** The wallet's interactive authorization request and the step it gets. */
    async function startInteraction(
        issuerState: string,
        redirectUri = WALLET_REDIRECT,
    ) {
        const response = await api()
            .post(`/issuers/${tenantId}/authorize/interactive`)
            .send({
                response_type: "code",
                client_id: "test-wallet",
                interaction_types_supported: "redirect_to_web",
                redirect_uri: redirectUri,
                state: "wallet-state",
                issuer_state: issuerState,
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
            })
            .expect(200);
        expect(response.body).toMatchObject({
            status: "require_interaction",
            type: "redirect_to_web",
        });
        // The PID the wallet presented in an earlier step of this authorization.
        const presentationSessionId = randomUUID();
        await app.get(CreateSession).execute({
            id: presentationSessionId,
            tenantId,
            status: SessionStatus.Completed,
            credentials: [
                { id: "pid", values: [{ family_name: "Rossi" }] },
            ] as never,
        });
        await app
            .get(DataSource)
            .getRepository(InteractiveAuthSessionEntity)
            .update(
                { tenantId, authSession: response.body.auth_session },
                {
                    completedStepsData: JSON.stringify([
                        { presentationSessionId, presentationConfigId: "pid" },
                    ]),
                },
            );
        return response.body as { auth_session: string; request_uri: string };
    }

    /** The stub authorization server's PAR endpoint; captures the request. */
    function stubPar() {
        const pushed: { body?: URLSearchParams } = {};
        nock(ASIP)
            .post("/par", (body) => {
                pushed.body = new URLSearchParams(body);
                return true;
            })
            .reply(201, { request_uri: "urn:asip:request:1", expires_in: 60 });
        return pushed;
    }

    /** Opens the step's request_uri in a browser; returns its cookie. */
    async function openInBrowser(requestUri: string) {
        const response = await api()
            .get(`/issuers/${tenantId}/authorize`)
            .query({ client_id: "test-wallet", request_uri: requestUri })
            .expect(303);
        const location = new URL(response.headers.location);
        expect(location.origin + location.pathname).toBe(`${ASIP}/authorize`);
        expect(location.searchParams.get("request_uri")).toBe(
            "urn:asip:request:1",
        );
        const setCookie = response.headers["set-cookie"] as unknown as
            | string[]
            | undefined;
        const cookie = setCookie?.[0]?.split(";")[0];
        expect(setCookie?.[0]).toMatch(/HttpOnly/i);
        expect(cookie).toBeDefined();
        return cookie as string;
    }

    function stubToken(token = ACCESS_TOKEN) {
        let dpopProof: string | undefined;
        let tokenBody: URLSearchParams | undefined;
        nock(ASIP)
            .post("/token")
            .reply(
                400,
                { error: "use_dpop_nonce" },
                { "DPoP-Nonce": "token-nonce" },
            )
            .post("/token", (body) => {
                tokenBody = new URLSearchParams(body);
                return true;
            })
            .matchHeader("dpop", (value) => {
                dpopProof = value;
                return true;
            })
            .reply(200, {
                access_token: token,
                token_type: "DPoP",
                expires_in: 300,
            });
        return () => ({ dpopProof, tokenBody });
    }

    async function requestCredential(offerUri: string, code: string) {
        const token = await api()
            .post(`/issuers/${tenantId}/authorize/token`)
            .type("form")
            .send({
                grant_type: "authorization_code",
                code,
                client_id: "test-wallet",
                redirect_uri: WALLET_REDIRECT,
                code_verifier: CODE_VERIFIER,
            })
            .expect(200);
        const holder = await generateKeyPair("ES256", { extractable: true });
        const privateJwk = await exportJWK(holder.privateKey);
        const publicJwk = await exportJWK(holder.publicKey);
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([privateJwk as Jwk]),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(offerUri);
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const nonce = await client.requestNonce({ issuerMetadata });
        const { jwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk,
            } as JwsSignerJwk,
            clientId: "test-wallet",
            issuedAt: new Date(),
            credentialConfigurationId: "citizen",
            nonce: nonce.c_nonce,
        });
        return client.retrieveCredentials({
            accessToken: token.body.access_token,
            credentialConfigurationId: "citizen",
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
    }

    test("signs the person in at the authentic source, binds the token to the session and retrieves the claim with it", async () => {
        const { uri, session } = await offer();
        const step = await startInteraction(issuerStateOf(uri));

        const pushed = stubPar();
        // Another or no client_id neither starts the step nor uses it up:
        // the ordinary pushed authorization request does not know it.
        for (const query of [
            { client_id: "other-wallet", request_uri: step.request_uri },
            { request_uri: step.request_uri },
        ]) {
            const refused = await api()
                .get(`/issuers/${tenantId}/authorize`)
                .query(query);
            expect(refused.status).toBe(400);
        }
        const cookie = await openInBrowser(step.request_uri);
        const par = pushed.body as URLSearchParams;
        expect(par.get("client_id")).toBe(CLIENT_ID);
        expect(par.get("code_challenge_method")).toBe("S256");
        expect(par.get("redirect_uri")).toMatch(
            /\/authorize\/authentic-sources\/callback$/,
        );
        // private_key_jwt signed through the key chain's KMS provider.
        const assertion = par.get("client_assertion") as string;
        expect(decodeJwt(assertion)).toMatchObject({
            iss: CLIENT_ID,
            sub: CLIENT_ID,
            aud: ASIP,
        });
        expect(decodeProtectedHeader(assertion).kid).toBeDefined();
        const state = par.get("state") as string;

        // The request_uri starts one authorization only.
        await api()
            .get(`/issuers/${tenantId}/authorize`)
            .query({ client_id: "test-wallet", request_uri: step.request_uri })
            .expect((response) => expect(response.status).not.toBe(303));

        const exchange = stubToken();
        const callback = await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({ state, code: "asip-code", iss: ASIP })
            .set("Cookie", cookie)
            .expect((response) => {
                if (response.status !== 303) throw new Error(response.text);
            });
        // Back to the wallet with its state and the issuer (RFC 9207).
        const back = new URL(callback.headers.location);
        expect(back.origin + back.pathname).toBe(WALLET_REDIRECT);
        expect(back.searchParams.get("state")).toBe("wallet-state");
        expect(back.searchParams.get("auth_session")).toBe(step.auth_session);
        const metadata = await api()
            .get(`/.well-known/oauth-authorization-server/issuers/${tenantId}`)
            .expect(200);
        expect(back.searchParams.get("iss")).toBe(metadata.body.issuer);
        const { dpopProof, tokenBody } = exchange();
        expect(tokenBody?.get("code_verifier")).toBeDefined();
        expect(sha256(tokenBody?.get("code_verifier") as string)).toBe(
            par.get("code_challenge"),
        );
        expect(decodeProtectedHeader(dpopProof as string).typ).toBe("dpop+jwt");
        expect(decodeJwt(dpopProof as string).nonce).toBe("token-nonce");

        // The token is stored for the session, encrypted.
        const stored = await authorizations.findOneByOrFail({
            sessionId: session,
        });
        expect(stored.status).toBe("authorized");
        const raw = await app
            .get(DataSource)
            .query(
                "SELECT token FROM authentic_source_authorization WHERE id = ?",
                [stored.id],
            );
        expect(JSON.stringify(raw)).not.toContain(ACCESS_TOKEN);

        // A second callback with the same state is refused.
        await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({ state, code: "asip-code", iss: ASIP })
            .set("Cookie", cookie)
            .expect(400);

        const followUp = await api()
            .post(`/issuers/${tenantId}/authorize/interactive`)
            .send({
                auth_session: step.auth_session,
                code_verifier: CODE_VERIFIER,
            })
            .expect(200);
        expect(followUp.body.status).toBe("ok");

        let retrieveProof: string | undefined;
        nock(ASIP)
            .post("/retrieve", {
                attributeIdentifiers: [
                    { attributeIdentifier: "urn:example:town" },
                ],
            })
            .matchHeader("authorization", `DPoP ${ACCESS_TOKEN}`)
            .matchHeader("dpop", (value) => {
                retrieveProof = value;
                return true;
            })
            .reply(200, {
                attributes: [
                    {
                        attributeIdentifier: "urn:example:town",
                        attributeValue: { value: "Turin" },
                    },
                ],
                provider: { legalName: "Example Registry" },
            });
        const response = await requestCredential(uri, followUp.body.code);
        const credential = (response.credentialResponse.credentials?.[0] as any)
            .credential as string;
        const claims = await sdjwt.getClaims<any>(credential);
        expect(claims.town).toBe("Turin");
        expect(decodeJwt(retrieveProof as string).ath).toBe(
            sha256(ACCESS_TOKEN),
        );

        const events = await api()
            .get(`/events?sessionId=${session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .expect(200);
        const types = (events.body as { type: string }[]).map((e) => e.type);
        expect(types).toContain("authentic_source.authorized");
        const binding = (
            events.body as { type: string; details: Record<string, unknown> }[]
        ).find((e) => e.type === "subject_binding.checked");
        expect(binding?.details).toMatchObject({
            stage: "authentic_source",
            authenticSourceId: "registry",
            outcome: "match",
            action: "issue",
        });
        expect(JSON.stringify(binding)).not.toContain("Rossi");
        const called = (
            events.body as { type: string; details: Record<string, unknown> }[]
        ).find((e) => e.type === "claim_source.called");
        expect(called?.details).toMatchObject({
            sourceType: "etsi-119478",
            sourceId: "registry",
            interface: "retrieve",
            status: "answered",
            claims: ["town"],
            attestedBy: { provider: "Example Registry" },
        });
        expect(JSON.stringify(events.body)).not.toContain("Turin");
    });

    test("refuses the credential when someone else signed in at the authentic source", async () => {
        const { uri, session } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const pushed = stubPar();
        const cookie = await openInBrowser(step.request_uri);
        stubToken(accessToken("Bianchi"));
        await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({ state: pushed.body?.get("state"), code: "c", iss: ASIP })
            .set("Cookie", cookie)
            .expect(303);
        const followUp = await api()
            .post(`/issuers/${tenantId}/authorize/interactive`)
            .send({
                auth_session: step.auth_session,
                code_verifier: CODE_VERIFIER,
            })
            .expect(200);
        const retrieve = nock(ASIP).post("/retrieve").reply(200, {});

        const error = await requestCredential(uri, followUp.body.code).then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (e: Openid4vciRetrieveCredentialsError) => e,
        );
        expect(
            error.response.credentialErrorResponseResult?.data,
        ).toMatchObject({
            error: "credential_request_denied",
            error_description: "Subject binding mismatch",
        });
        expect(retrieve.isDone()).toBe(false);
        const events = await api()
            .get(`/events?sessionId=${session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .expect(200);
        expect(
            (
                events.body as {
                    type: string;
                    details: Record<string, unknown>;
                }[]
            ).find((e) => e.type === "subject_binding.checked")?.details,
        ).toMatchObject({
            stage: "authentic_source",
            outcome: "mismatch",
            action: "reject",
        });
    });

    test("refuses a callback in another browser", async () => {
        const { uri } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const pushed = stubPar();
        await openInBrowser(step.request_uri);
        const state = pushed.body?.get("state") as string;
        const tokenCalls = nock(ASIP).post("/token").reply(500);

        const response = await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({ state, code: "stolen-code", iss: ASIP })
            .expect(400);
        expect(response.text).toContain("not started in this browser");
        expect(tokenCalls.isDone()).toBe(false);

        // The wallet cannot finish the step either.
        await api()
            .post(`/issuers/${tenantId}/authorize/interactive`)
            .send({
                auth_session: step.auth_session,
                code_verifier: CODE_VERIFIER,
            })
            .expect(400);
    });

    test("refuses a callback that names another issuer and tells the wallet", async () => {
        const { uri } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const pushed = stubPar();
        const cookie = await openInBrowser(step.request_uri);
        const response = await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({
                state: pushed.body?.get("state"),
                code: "c",
                iss: "http://attacker.test",
            })
            .set("Cookie", cookie)
            .expect(303);
        // The wallet is known: the browser goes back to it with the error.
        const back = new URL(response.headers.location);
        expect(back.origin + back.pathname).toBe(WALLET_REDIRECT);
        expect(back.searchParams.get("error")).toBe("access_denied");
        expect(back.searchParams.get("error_description")).toBe(
            "The sign-in at the authentic source did not complete",
        );
        expect(back.searchParams.get("state")).toBe("wallet-state");
        expect(back.searchParams.has("auth_session")).toBe(false);

        // The step is not completed: the wallet cannot continue.
        await api()
            .post(`/issuers/${tenantId}/authorize/interactive`)
            .send({
                auth_session: step.auth_session,
                code_verifier: CODE_VERIFIER,
            })
            .expect(400);
    });

    test("keeps the error a callback names out of the event register", async () => {
        const { uri, session } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const pushed = stubPar();
        const cookie = await openInBrowser(step.request_uri);
        const warn = vi.spyOn(Logger.prototype, "warn");
        await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({
                state: pushed.body?.get("state"),
                error: "Erika Mustermann",
                iss: ASIP,
            })
            .set("Cookie", cookie)
            .expect(303);
        // The operator still finds it in the server log.
        const warnings = warn.mock.calls.map(([message]) => String(message));
        warn.mockRestore();
        expect(warnings).toContainEqual(
            expect.stringMatching(
                new RegExp(
                    `Erika Mustermann.*sessionId=${session}, authenticSourceId=registry$`,
                ),
            ),
        );
        const events = await api()
            .get(`/events?sessionId=${session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .expect(200);
        expect(events.body).toContainEqual(
            expect.objectContaining({
                type: "authentic_source.authorized",
                outcome: "failure",
                reason: "The sign-in at the authentic source failed",
            }),
        );
        expect(JSON.stringify(events.body)).not.toContain("Mustermann");
    });

    test("logs a callback of an unknown authorization without what it sent", async () => {
        const warn = vi.spyOn(Logger.prototype, "warn");
        await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({ state: "unknown-state", code: "unknown-code", iss: ASIP })
            .expect(400);
        const lines = warn.mock.calls
            .map(([message]) => String(message))
            .filter((message) => message.includes("authentic source failed"));
        warn.mockRestore();
        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toMatch(/sessionId=|unknown-/);
    });

    test("names the cause of a failed token request in the server log only", async () => {
        const { uri, session } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const pushed = stubPar();
        const cookie = await openInBrowser(step.request_uri);
        nock(ASIP).post("/token").replyWithError("connection refused");
        const warn = vi.spyOn(Logger.prototype, "warn");
        const response = await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({
                state: pushed.body?.get("state"),
                code: "secret-code",
                iss: ASIP,
            })
            .set("Cookie", cookie)
            .expect(303);
        const warnings = warn.mock.calls.map(([message]) => String(message));
        warn.mockRestore();
        const cause = `Request to ${ASIP}/token failed`;
        const line = warnings.find((message) => message.includes(cause));
        expect(line).toContain(`sessionId=${session}`);
        expect(JSON.stringify(warnings)).not.toContain("secret-code");
        const back = new URL(response.headers.location);
        expect(back.searchParams.get("error")).toBe("server_error");
        expect(back.searchParams.get("error_description")).toBe(
            "The sign-in at the authentic source did not complete",
        );
    });

    test("shows the error page when the wallet's redirect_uri cannot be followed", async () => {
        const { uri } = await offer();
        const step = await startInteraction(
            issuerStateOf(uri),
            "http://wallet.example/callback",
        );
        const pushed = stubPar();
        const cookie = await openInBrowser(step.request_uri);
        const response = await api()
            .get(`/issuers/${tenantId}/authorize/authentic-sources/callback`)
            .query({
                state: pushed.body?.get("state"),
                code: "c",
                iss: "http://attacker.test",
            })
            .set("Cookie", cookie)
            .expect(400);
        expect(response.headers.location).toBeUndefined();
        expect(response.text).toContain("issuer");
    });

    test("sends the authentic source nothing signed by a key chain that is no access key chain", async () => {
        // As stored before saving checked the usage type.
        const { authenticSources } = await issuanceConfigs.findOneByOrFail({
            tenantId,
        });
        const attestation = await app
            .get(DataSource)
            .getRepository(KeyChainEntity)
            .findOneByOrFail({ tenantId, usageType: "attestation" as never });
        await issuanceConfigs.update(
            { tenantId },
            {
                authenticSources: authenticSources?.map((source) => ({
                    ...source,
                    keyChainId: attestation.id,
                })) as never,
            },
        );
        const warn = vi.spyOn(Logger.prototype, "warn");
        try {
            const { uri } = await offer();
            const step = await startInteraction(issuerStateOf(uri));
            const pushed = stubPar();
            await api()
                .get(`/issuers/${tenantId}/authorize`)
                .query({
                    client_id: "test-wallet",
                    request_uri: step.request_uri,
                })
                .expect(400);
            expect(pushed.body).toBeUndefined();
            expect(
                warn.mock.calls.map(([message]) => String(message)),
            ).toContainEqual(
                expect.stringContaining(
                    'has usage type "attestation"; authenticSources[].keyChainId needs',
                ),
            );
        } finally {
            warn.mockRestore();
            await issuanceConfigs.update(
                { tenantId },
                { authenticSources: authenticSources as never },
            );
        }
    });

    test("the management API cannot complete an authentic source step", async () => {
        const { uri } = await offer();
        const step = await startInteraction(issuerStateOf(uri));
        const response = await api()
            .post(
                `/issuers/${tenantId}/authorize/interactive/complete-web-auth/${step.auth_session}`,
            )
            .trustLocalhost()
            .set("Authorization", `Bearer ${ctx.authToken}`)
            .expect(200);
        expect(response.body.success).toBeUndefined();
        expect(response.body.error).toBe("not_found");
    });
});
