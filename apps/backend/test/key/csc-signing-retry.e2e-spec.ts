import { verify, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import type { Jwk, JwsSignerJwk } from "@owf/jose";
import { IssuerSigned } from "@owf/mdoc";
import { exportJWK, generateKeyPair } from "jose";
import request from "supertest";
import type { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { StatusMapping } from "../../src/issuer/status-list/entities/status-mapping.entity.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import {
    callbacks,
    clientToken,
    getSignJwsCallback,
    getToken,
    readConfig,
} from "../utils.js";
import {
    CSC_SIGN_FAILURE_DESCRIPTION,
    cscProvider,
    type SignHashRequest,
    startCscServer,
    stopServers,
} from "./csc-stub.js";

const PROVIDER_ID = "csc-retry";
const CONFIGURATION = "csc-pid";
const APPROVAL_CONFIGURATION = "csc-pid-approval";
const MDOC_CONFIGURATION = "csc-mdoc";
const MDOC_DOCTYPE = "org.example.csc.retry.1";

interface RegisterEvent {
    type: string;
    outcome: "success" | "failure";
    reason: string | null;
    details: Record<string, unknown> | null;
}

/**
 * CSC-5 (#1766): a signing call of the CSC provider that fails, and the
 * wallet's retry. The retry issues exactly one credential per key, a failed
 * attempt leaves no status entry, and the event register shows the failed
 * and the successful signing call.
 */
describe("CSC signing failure and retry (e2e)", () => {
    let csc: Awaited<ReturnType<typeof startCscServer>>;
    let servers: Server[];
    let app: INestApplication<App>;
    let authToken: string;
    let approverToken: string;
    let walletClientId: string;
    let dataSource: DataSource;

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({
        get: (path: string) =>
            api().get(path).set("Authorization", `Bearer ${token}`),
        post: (path: string, body: object = {}) =>
            api().post(path).set("Authorization", `Bearer ${token}`).send(body),
    });

    /**
     * The wallet's HTTP calls, answered by the app without a listening port:
     * every URL is sent to the app with its path, method, headers and body.
     */
    const appFetch = async (
        input: string | URL | Request,
        init: RequestInit = {},
    ): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : input);
        const path = `${url.pathname}${url.search}`;
        const method = (init.method ?? "GET").toUpperCase();
        let call = method === "POST" ? api().post(path) : api().get(path);
        new Headers(init.headers).forEach((value, name) => {
            call = call.set(name, value);
        });
        if (init.body !== undefined && init.body !== null) {
            call = call.send(String(init.body));
        }
        const response = await call;
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
            if (value !== undefined) {
                headers.set(
                    name,
                    Array.isArray(value) ? value.join(", ") : String(value),
                );
            }
        }
        const noBody = [204, 205, 304].includes(response.status);
        return new Response(noBody ? null : (response.text ?? ""), {
            status: response.status,
            headers,
        });
    };

    /** A holder key and a proof signer for it. */
    async function holderKey() {
        const pair = await generateKeyPair("ES256", { extractable: true });
        return {
            privateJwk: (await exportJWK(pair.privateKey)) as Jwk,
            publicJwk: (await exportJWK(pair.publicKey)) as Jwk,
        };
    }

    /** Offers `configurationId` and takes the wallet up to the access token. */
    async function startIssuance(configurationId: string, keyCount = 1) {
        const offer = await as(authToken)
            .post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: [configurationId],
                flow: "pre_authorized_code",
            })
            .expect(201);
        const keys = await Promise.all(
            Array.from({ length: keyCount }, () => holderKey()),
        );
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                fetch: appFetch,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback(keys.map((key) => key.privateJwk)),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offer.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        const credentialEndpoint = new URL(
            issuerMetadata.credentialIssuer.credential_endpoint,
        ).pathname;
        const deferredEndpoint = issuerMetadata.credentialIssuer
            .deferred_credential_endpoint
            ? new URL(
                  issuerMetadata.credentialIssuer.deferred_credential_endpoint,
              ).pathname
            : undefined;

        /**
         * Sends a credential request as a wallet does: a fresh nonce from
         * the nonce endpoint and one proof per key.
         */
        async function requestCredential() {
            const { c_nonce } = await client.requestNonce({ issuerMetadata });
            const jwts: string[] = [];
            for (const key of keys) {
                const { jwt } = await client.createCredentialRequestJwtProof({
                    issuerMetadata,
                    signer: {
                        method: "jwk",
                        alg: "ES256",
                        publicJwk: key.publicJwk,
                    } as JwsSignerJwk,
                    clientId: walletClientId,
                    issuedAt: new Date(),
                    credentialConfigurationId: configurationId,
                    nonce: c_nonce,
                });
                jwts.push(jwt);
            }
            return api()
                .post(credentialEndpoint)
                .set(
                    "Authorization",
                    `Bearer ${accessTokenResponse.access_token}`,
                )
                .send({
                    credential_configuration_id: configurationId,
                    proofs: { jwt: jwts },
                });
        }

        /** Polls the deferred credential endpoint for `transactionId`. */
        function pollDeferred(transactionId: string) {
            return api()
                .post(deferredEndpoint!)
                .set(
                    "Authorization",
                    `Bearer ${accessTokenResponse.access_token}`,
                )
                .send({ transaction_id: transactionId });
        }

        return {
            session: offer.body.session as string,
            requestCredential,
            pollDeferred,
        };
    }

    async function eventsOf(sessionId: string): Promise<RegisterEvent[]> {
        const response = await as(authToken)
            .get(`/events?sessionId=${sessionId}`)
            .expect(200);
        return response.body as RegisterEvent[];
    }

    const signingOutcomes = (events: RegisterEvent[]) =>
        events
            .filter((event) => event.type === "credential.signed")
            .map((event) => event.outcome);

    const statusEntriesOf = (sessionId: string) =>
        dataSource
            .getRepository(StatusMapping)
            .find({ where: { sessionId }, order: { index: "ASC" } });

    /**
     * The status entries the failed attempts allocated, from their
     * `credential.prepared` events: none of them may remain in the status
     * mapping, so no index is ever handed to two credentials.
     */
    function preparedIndexes(events: RegisterEvent[]): number[] {
        return events
            .filter((event) => event.type === "credential.prepared")
            .map(
                (event) =>
                    (event.details!.statusList as { index: number }).index,
            );
    }

    /** The signHash calls the CSC provider refused so far. */
    const refusedSignHashes = () =>
        csc.signRequests.filter(
            (call: SignHashRequest) =>
                call.endpoint === "signHash" && call.failed,
        ).length;

    /** The wallet sees a retryable server error that names no internals. */
    function expectRetryableFailure(response: request.Response) {
        expect(response.status).toBe(500);
        expect(response.body).toMatchObject({
            error: "server_error",
            error_description: expect.stringContaining(
                "send the request again",
            ),
        });
        expect(response.text).not.toContain(CSC_SIGN_FAILURE_DESCRIPTION);
        expect(response.text).not.toContain(PROVIDER_ID);
    }

    beforeAll(async () => {
        rmSync("../../tmp/service.db", { force: true });
        csc = await startCscServer();
        servers = [csc.server];

        const configFolder = mkdtempSync(
            join(tmpdir(), "eudiplo-csc-retry-test-"),
        );
        writeFileSync(
            join(configFolder, "kms.json"),
            JSON.stringify({
                defaultProvider: "db",
                providers: [
                    { id: "db", type: "db" },
                    cscProvider(PROVIDER_ID, csc.baseUrl),
                ],
            }),
        );

        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    load: [() => ({ CONFIG_FOLDER: configFolder })],
                }),
                AppModule,
            ],
        }).compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        const configService = app.get(ConfigService);
        configService.set("CONFIG_IMPORT_MODE", "disabled");
        await app.init();
        dataSource = app.get(DataSource);

        walletClientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
        authToken = await getToken(
            app,
            walletClientId,
            configService.getOrThrow<string>("AUTH_CLIENT_SECRET"),
            "root",
            [Role.AuditRead, Role.IssuanceApprove],
        );
        approverToken = await clientToken(app, authToken, "approver", [
            Role.IssuanceApprove,
        ]);

        // Credentials are signed through the CSC provider; status lists
        // with a key of the database.
        const attestation = await as(authToken)
            .post("/key-chain", {
                type: KeyChainType.Standalone,
                usageType: "attestation",
                kmsProvider: PROVIDER_ID,
            })
            .expect(201);
        await as(authToken)
            .post(
                "/key-chain/import",
                readConfig(
                    resolve(
                        __dirname,
                        "../fixtures/haip/key-chains/status-list.json",
                    ),
                ),
            )
            .expect(201);
        await as(authToken)
            .post("/issuer/config", {
                authorizationServers: [
                    {
                        id: "issuer-built-in",
                        type: "built-in",
                        walletAttestationRequired: false,
                    },
                ],
                batchSize: 10,
                dPopRequired: false,
                credentialResponseEncryption: false,
                credentialRequestEncryption: false,
                walletAttestationRequired: false,
                walletProviderTrustLists: [],
                display: [{ locale: "en-US", name: "CSC Retry Issuer" }],
            })
            .expect(201);
        for (const [id, approval] of [
            [CONFIGURATION, undefined],
            [APPROVAL_CONFIGURATION, {}],
        ] as const) {
            await as(authToken)
                .post("/issuer/credentials", {
                    id,
                    keyChainId: attestation.body.id,
                    config: {
                        format: "dc+sd-jwt",
                        display: [{ name: "PID", locale: "en-US" }],
                    },
                    vct: `urn:test:${id}`,
                    keyBinding: true,
                    statusManagement: true,
                    lifeTime: 3600,
                    fields: [
                        {
                            path: ["given_name"],
                            type: "string",
                            defaultValue: "ERIKA",
                            mandatory: true,
                            disclosable: true,
                        },
                    ],
                    ...(approval ? { approval } : {}),
                })
                .expect(201);
        }
        await as(authToken)
            .post("/issuer/credentials", {
                id: MDOC_CONFIGURATION,
                keyChainId: attestation.body.id,
                config: {
                    format: "mso_mdoc",
                    docType: MDOC_DOCTYPE,
                    display: [{ name: "mDOC", locale: "en-US" }],
                },
                keyBinding: true,
                statusManagement: true,
                lifeTime: 3600,
                fields: [
                    {
                        namespace: MDOC_DOCTYPE,
                        path: ["given_name"],
                        type: "string",
                        defaultValue: "ERIKA",
                        mandatory: true,
                    },
                ],
            })
            .expect(201);
    });

    afterAll(async () => {
        await app?.close();
        await stopServers(servers ?? []);
    });

    test("a failed signing call is retried with a fresh nonce and issues one credential", async () => {
        const wallet = await startIssuance(CONFIGURATION);
        const refused = refusedSignHashes();
        csc.failSignHash();

        expectRetryableFailure(await wallet.requestCredential());
        expect(refusedSignHashes()).toBe(refused + 1);
        expect(await statusEntriesOf(wallet.session)).toEqual([]);

        const retry = await wallet.requestCredential();
        expect(retry.status).toBe(200);
        expect(retry.body.credentials).toHaveLength(1);

        const entries = await statusEntriesOf(wallet.session);
        expect(entries).toHaveLength(1);
        const events = await eventsOf(wallet.session);
        expect(signingOutcomes(events)).toEqual(["failure", "success"]);
        const [failedIndex, issuedIndex] = preparedIndexes(events);
        // The failed attempt's index is retired, not reused.
        expect(failedIndex).not.toBe(issuedIndex);
        expect(entries.map((entry) => entry.index)).toEqual([issuedIndex]);
        const failure = events.find(
            (event) =>
                event.type === "credential.signed" &&
                event.outcome === "failure",
        )!;
        expect(JSON.stringify(failure)).not.toContain(
            CSC_SIGN_FAILURE_DESCRIPTION,
        );
        expect(
            events.filter((event) => event.type === "credential.delivered"),
        ).toHaveLength(1);
    });

    test("an mDOC whose signing call fails is retried with a fresh nonce and issues one credential", async () => {
        const wallet = await startIssuance(MDOC_CONFIGURATION);
        const refused = refusedSignHashes();
        csc.failSignHash();

        expectRetryableFailure(await wallet.requestCredential());
        expect(refusedSignHashes()).toBe(refused + 1);
        expect(await statusEntriesOf(wallet.session)).toEqual([]);

        const retry = await wallet.requestCredential();
        expect(retry.status).toBe(200);
        expect(retry.body.credentials).toHaveLength(1);
        const issuerSigned = IssuerSigned.fromEncodedForOid4Vci(
            retry.body.credentials[0].credential,
        );
        expect(issuerSigned.getPrettyClaims(MDOC_DOCTYPE)).toEqual({
            given_name: "ERIKA",
        });
        // Signed by the CSC service with the key of the leaf certificate.
        const x5chain =
            issuerSigned.issuerAuth.unprotectedHeaders.headers?.get(33);
        const leaf = (Array.isArray(x5chain) ? x5chain[0] : x5chain) as
            | Uint8Array
            | undefined;
        expect(leaf).toBeInstanceOf(Uint8Array);
        expect(
            verify(
                "sha256",
                issuerSigned.issuerAuth.toBeSigned(),
                {
                    key: new X509Certificate(Buffer.from(leaf!)).publicKey,
                    dsaEncoding: "ieee-p1363",
                },
                issuerSigned.issuerAuth.signature,
            ),
        ).toBe(true);

        const entries = await statusEntriesOf(wallet.session);
        expect(entries).toHaveLength(1);
        const events = await eventsOf(wallet.session);
        expect(signingOutcomes(events)).toEqual(["failure", "success"]);
        const [failedIndex, issuedIndex] = preparedIndexes(events);
        expect(failedIndex).not.toBe(issuedIndex);
        expect(entries.map((entry) => entry.index)).toEqual([issuedIndex]);
        expect(
            events.find((event) => event.type === "credential.signed")?.details,
        ).toMatchObject({ format: "mso_mdoc" });
    });

    test("a batch whose second signing call fails leaves no status entry; the retry issues the whole batch once", async () => {
        const wallet = await startIssuance(CONFIGURATION, 2);
        const refused = refusedSignHashes();
        csc.failSignHash({ after: 1 });

        expectRetryableFailure(await wallet.requestCredential());
        expect(refusedSignHashes()).toBe(refused + 1);
        // The first credential was signed, but never delivered.
        expect(await statusEntriesOf(wallet.session)).toEqual([]);

        const retry = await wallet.requestCredential();
        expect(retry.status).toBe(200);
        expect(retry.body.credentials).toHaveLength(2);

        const entries = await statusEntriesOf(wallet.session);
        expect(entries).toHaveLength(2);
        const events = await eventsOf(wallet.session);
        expect(signingOutcomes(events)).toEqual([
            "success",
            "failure",
            "success",
            "success",
        ]);
        const indexes = preparedIndexes(events);
        expect(entries.map((entry) => entry.index).sort()).toEqual(
            indexes.slice(2).sort(),
        );
        const delivered = events.filter(
            (event) => event.type === "credential.delivered",
        );
        expect(delivered).toHaveLength(1);
        expect(delivered[0].details!.credentialDigests).toHaveLength(2);
    });

    test("a deferred credential whose signing fails stays pending; the next approval issues it once", async () => {
        const wallet = await startIssuance(APPROVAL_CONFIGURATION);
        const deferred = await wallet.requestCredential();
        expect(deferred.status).toBe(202);
        const transactionId = deferred.body.transaction_id as string;
        const { datasetDigest } = (
            await as(approverToken)
                .get(`/issuer/deferred/${transactionId}`)
                .expect(200)
        ).body;

        const refused = refusedSignHashes();
        csc.failSignHash();
        const failed = await as(approverToken).post(
            `/issuer/deferred/${transactionId}/approve`,
            { datasetDigest },
        );
        expect(failed.status).toBe(503);
        expect(refusedSignHashes()).toBe(refused + 1);
        expect(failed.text).not.toContain(CSC_SIGN_FAILURE_DESCRIPTION);
        expect(await statusEntriesOf(wallet.session)).toEqual([]);
        // The wallet keeps waiting.
        expect((await wallet.pollDeferred(transactionId)).status).toBe(202);

        const approved = await as(approverToken)
            .post(`/issuer/deferred/${transactionId}/approve`, {
                datasetDigest,
            })
            .expect(200);
        expect(approved.body.status).toBe("ready");

        const delivered = await wallet.pollDeferred(transactionId);
        expect(delivered.status).toBe(200);
        expect(delivered.body.credentials).toHaveLength(1);
        expect(await statusEntriesOf(wallet.session)).toHaveLength(1);
        const events = await eventsOf(wallet.session);
        expect(signingOutcomes(events)).toEqual(["failure", "success"]);
        expect(
            events.filter((event) => event.type === "deferred.completed"),
        ).toHaveLength(1);
    });
});
