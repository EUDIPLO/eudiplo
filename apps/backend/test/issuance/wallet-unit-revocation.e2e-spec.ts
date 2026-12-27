import { createHash } from "node:crypto";
import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import {
    clientAuthenticationAnonymous,
    clientAuthenticationClientAttestationJwt,
} from "@openid4vc/oauth2";
import {
    createKeyAttestationJwt,
    Openid4vciClient,
    type Openid4vciRetrieveCredentialsError,
} from "@openid4vc/openid4vci";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import {
    CoseKey,
    IdentifierList,
    IdentifierListCwt,
    SignatureAlgorithm,
} from "@owf/mdoc";
import { StatusList } from "@owf/token-status-list";
import { X509Certificate } from "@peculiar/x509";
import {
    decodeJwt,
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
    importPKCS8,
    SignJWT,
} from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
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
import { CredentialWalletUnit } from "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../../src/issuer/status-list/entities/status-list.entity.js";
import { WalletUnitStatusCheckJob } from "../../src/issuer/wallet-unit-revocation/adapters/wallet-unit-status-check.job.js";
import { StatusListVerifierService } from "../../src/trust/status-list-verifier.service.js";
import { mdocContext } from "../../src/verifier/presentations/mdoc-context.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import {
    certificateFailure,
    periodsOutside,
} from "../trust/attestation-certificate-periods.fixture.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";
import {
    configureTrustedAttestationProvider,
    generateSelfSignedCertificate,
} from "./attestation-trust-helpers.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

const HOST = "http://localhost:8787";
const STATUS_PATH = "/wua-status";
const STATUS_URI = `${HOST}${STATUS_PATH}`;
const WALLET_UNIT_IDX = 5;
/** Index of the wallet instance (WIA `client_status`) in the same list. */
const WALLET_INSTANCE_IDX = 9;
const IDS_PATH = "/wua-ids";
const IDS_URI = `${HOST}${IDS_PATH}`;
/** Identifier of the wallet unit's key storage in the identifier list. */
const KEY_STORAGE_ID = new Uint8Array([1, 2, 3, 4]);
/** Identifier of the wallet instance in the same identifier list. */
const WALLET_INSTANCE_ID = new Uint8Array([5, 6, 7, 8]);

/**
 * Which mechanisms an attestation's status names: the provider's status
 * list, its identifier list (ETSI TS 119 472-1 EAA-6.2.10.1-14), or both.
 */
type StatusMechanisms = "statusList" | "identifierList" | "both";

/** The `status` of an attestation that names `mechanisms`. */
function statusClaim(
    mechanisms: StatusMechanisms,
    idx: number,
    id: Uint8Array,
) {
    return {
        ...(mechanisms !== "identifierList" && {
            status_list: { uri: STATUS_URI, idx },
        }),
        ...(mechanisms !== "statusList" && {
            identifier_list: {
                uri: IDS_URI,
                id: Buffer.from(id).toString("base64url"),
            },
        }),
    };
}

type Signer = { certificate: X509Certificate; privateKey: CryptoKey };

async function signingKey(signer: Signer) {
    const pkcs8 = await globalThis.crypto.subtle.exportKey(
        "pkcs8",
        signer.privateKey,
    );
    return importPKCS8(
        `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString("base64")}\n-----END PRIVATE KEY-----`,
        "ES256",
    );
}

/**
 * A status list of the wallet provider, signed with `signer` (its
 * attestation or a revocation certificate). `revoked` revokes the wallet
 * unit's key storage, or the listed indexes.
 */
async function walletUnitStatusList(
    signer: Signer,
    revoked: boolean | number[],
) {
    const elements = new Array(16).fill(0);
    for (const idx of revoked === true
        ? [WALLET_UNIT_IDX]
        : revoked === false
          ? []
          : revoked) {
        elements[idx] = 1;
    }
    const lst = Buffer.from(
        new StatusList(elements, 1).compressStatusListToBytes(),
    ).toString("base64url");
    return new SignJWT({
        sub: STATUS_URI,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        ttl: 300,
        status_list: { bits: 1, lst },
    })
        .setProtectedHeader({
            alg: "ES256",
            typ: "statuslist+jwt",
            x5c: [signer.certificate.toString("base64")],
        })
        .sign(await signingKey(signer));
}

function serveStatusList(jwt: string) {
    nock(HOST).persist().get(STATUS_PATH).reply(200, jwt, {
        "Content-Type": "application/statuslist+jwt",
    });
}

/**
 * An identifier list of the wallet provider (EAA-6.2.10.1-09), signed with
 * `signer` and with its certificate in the protected `x5chain` header, that
 * lists `revoked`.
 */
async function walletUnitIdentifierList(signer: Signer, revoked: Uint8Array[]) {
    const now = Math.floor(Date.now() / 1000);
    const token = await new IdentifierListCwt({
        payload: {
            uri: IDS_URI,
            issuedAt: new Date(now * 1000),
            expirationTime: new Date((now + 3600) * 1000),
            identifierList: IdentifierList.create({ identifiers: revoked }),
        },
        protectedHeaders: new Map<number, unknown>([
            [1, SignatureAlgorithm.ES256],
            [33, [new Uint8Array(signer.certificate.rawData)]],
        ]),
    }).signAndEncode(
        {
            signingKey: CoseKey.fromJwk(
                (await exportJWK(signer.privateKey)) as Record<string, unknown>,
            ),
            algorithm: SignatureAlgorithm.ES256,
        },
        { sign: mdocContext.cose.sign1.sign },
    );
    return Buffer.from(token);
}

function serveIdentifierList(token: Buffer) {
    nock(HOST).persist().get(IDS_PATH).reply(200, token, {
        "Content-Type": "application/identifierlist+cwt",
    });
}

describe("Issuance - revocation with the wallet unit", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let ctx: IssuanceTestContext;
    let provider: Signer & { publicKey: CryptoKey };
    let restore: () => Promise<unknown>;
    const configId = `pid-wallet-unit-${Date.now()}`;
    /** Requires key attestations, but does not follow the wallet unit. */
    const plainConfigId = `pid-key-attestation-${Date.now()}`;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({ extraRoles: [Role.TenantAdmin] });
        app = ctx.app;
        authToken = ctx.authToken;

        await request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                id: "wallet-unit-events",
                name: "Wallet unit events",
                url: `${HOST}/revoked`,
                auth: { type: "none" },
            })
            .expect(201);

        const base = await request(app.getHttpServer())
            .get("/issuer/credentials/pid-no-key")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const { tenantId: _tenantId, tenant: _tenant, ...config } = base.body;
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...config,
                id: configId,
                statusManagement: true,
                revokeWithWalletUnit: true,
                webhookEndpointId: "wallet-unit-events",
                config: {
                    ...config.config,
                    proofTypesSupported: ["attestation", "jwt"],
                    keyAttestationsRequired: {},
                },
            })
            .expect(201);
        await request(app.getHttpServer())
            .post("/issuer/credentials")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                ...config,
                id: plainConfigId,
                statusManagement: true,
                config: {
                    ...config.config,
                    proofTypesSupported: ["attestation", "jwt"],
                    keyAttestationsRequired: {},
                },
            })
            .expect(201);
    });

    afterEach(async () => {
        nock.cleanAll();
        // A revocation a test did not receive stays pending and would make
        // the next test's revocation to the same endpoint wait behind it.
        await app
            .get(DataSource)
            .getRepository(WebhookEventEntity)
            .delete({ status: "pending" });
        app.get(StatusListVerifierService).clearCache();
        await restore?.();
    });

    afterAll(async () => {
        for (const id of [configId, plainConfigId]) {
            await request(app.getHttpServer())
                .delete(`/issuer/credentials/${id}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        }
        await app?.close();
    });

    async function issue(
        /** `none`: a `jwt` proof without a key attestation. */
        proofType: "attestation" | "jwt" | "none" = "attestation",
        credentialConfigurationId = configId,
        options: {
            /**
             * Name the wallet unit in `key_storage_status.status` (TS3 1.5)
             * instead of the top-level `status` claim.
             */
            ts3?: boolean;
            /**
             * Authenticate at the token endpoint with a TS3 1.5 wallet
             * attestation whose `client_status` names index
             * {@link WALLET_INSTANCE_IDX} of the provider's list.
             */
            walletAttestation?: boolean;
            /** Seconds from now until `client_status.exp` (default 31 days). */
            walletMaintainedFor?: number;
            /** Seconds from now until `key_storage_status.exp` (default 31 days). */
            keyMaintainedFor?: number;
            /** Webhook endpoint of the offer. */
            webhookEndpointId?: string;
            /**
             * What the key attestation's status names (default the status
             * list entry {@link WALLET_UNIT_IDX}; the identifier list entry
             * is {@link KEY_STORAGE_ID}); `none` leaves out both
             * `key_storage_status` and `status`.
             */
            keyStatus?: StatusMechanisms | "none";
            /**
             * What the wallet attestation's `client_status.status` names
             * (default the status list entry {@link WALLET_INSTANCE_IDX}; the
             * identifier list entry is {@link WALLET_INSTANCE_ID}); `none`
             * leaves out `client_status`.
             */
            walletStatus?: StatusMechanisms | "none";
        } = {},
    ): Promise<{ sessionId: string; credential: string }> {
        const offer = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: [credentialConfigurationId],
                flow: "pre_authorized_code",
                reference: "order-4711",
                ...(options.webhookEndpointId
                    ? { webhookEndpointId: options.webhookEndpointId }
                    : {}),
            })
            .expect(201);

        const providerPrivateJwk = await exportJWK(provider.privateKey);
        const providerPublicJwk = await exportJWK(provider.publicKey);
        const holder = await generateKeyPair("ES256", { extractable: true });
        const holderPublicJwk = await exportJWK(holder.publicKey);
        const holderPrivateJwk = await exportJWK(holder.privateKey);
        let client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offer.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        if (options.walletAttestation) {
            const authorizationServer =
                issuerMetadata.authorizationServers?.[0]?.issuer ??
                credentialOffer.credential_issuer;
            const now = Math.floor(Date.now() / 1000);
            const clientAttestationJwt = await new SignJWT({
                sub: "wallet-instance",
                aud: [authorizationServer],
                iat: now,
                exp: now + 300,
                cnf: { jwk: holderPublicJwk },
                ...(options.walletStatus !== "none" && {
                    client_status: {
                        status: statusClaim(
                            options.walletStatus ?? "statusList",
                            WALLET_INSTANCE_IDX,
                            WALLET_INSTANCE_ID,
                        ),
                        exp: now + (options.walletMaintainedFor ?? 31 * 86400),
                    },
                }),
            })
                .setProtectedHeader({
                    alg: "ES256",
                    typ: "oauth-client-attestation+jwt",
                    x5c: [provider.certificate.toString("base64")],
                })
                .sign(await signingKey(provider));
            client = new Openid4vciClient({
                callbacks: {
                    ...callbacks,
                    clientAuthentication:
                        clientAuthenticationClientAttestationJwt({
                            clientAttestationJwt,
                            callbacks: {
                                signJws: getSignJwsCallback([
                                    holderPrivateJwk as Jwk,
                                ]),
                                generateRandom: callbacks.generateRandom,
                            },
                        }),
                    signJws: getSignJwsCallback([holderPrivateJwk as Jwk]),
                },
            });
        }
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        const { c_nonce } = await client.requestNonce({ issuerMetadata });
        const attestation = await createKeyAttestationJwt({
            callbacks: {
                ...callbacks,
                signJws: getSignJwsCallback([providerPrivateJwk as Jwk]),
            },
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: providerPublicJwk,
            } as JwsSignerJwk,
            issuedAt: new Date(),
            expiresAt: new Date(Date.now() + 300_000),
            use:
                proofType !== "attestation"
                    ? "proof_type.jwt"
                    : "proof_type.attestation",
            attestedKeys: [holderPublicJwk as Jwk],
            nonce: c_nonce,
        });
        // The wallet unit attestation: the key attestation with a status
        // list or identifier list entry and the provider's certificate.
        const keyStatus = options.keyStatus ?? "statusList";
        const walletUnitStatus =
            keyStatus !== "none" &&
            statusClaim(keyStatus, WALLET_UNIT_IDX, KEY_STORAGE_ID);
        const walletUnitAttestation = await new SignJWT({
            ...decodeJwt(attestation),
            ...(!walletUnitStatus
                ? {}
                : options.ts3
                  ? {
                        key_storage_status: {
                            status: walletUnitStatus,
                            exp:
                                Math.floor(Date.now() / 1000) +
                                (options.keyMaintainedFor ?? 31 * 86400),
                        },
                    }
                  : { status: walletUnitStatus }),
        })
            .setProtectedHeader({
                ...decodeProtectedHeader(attestation),
                x5c: [provider.certificate.toString("base64")],
            })
            .sign(await signingKey(provider));

        const response = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId,
            issuerMetadata,
            proofs:
                proofType !== "attestation"
                    ? {
                          jwt: [
                              await new SignJWT({ nonce: c_nonce })
                                  .setProtectedHeader({
                                      alg: "ES256",
                                      typ: "openid4vci-proof+jwt",
                                      jwk: holderPublicJwk,
                                      ...(proofType === "jwt" && {
                                          key_attestation:
                                              walletUnitAttestation,
                                      }),
                                  })
                                  .setAudience(
                                      credentialOffer.credential_issuer,
                                  )
                                  .setIssuedAt()
                                  .sign(holder.privateKey),
                          ],
                      }
                    : { attestation: [walletUnitAttestation] },
        });
        const credential = response.credentialResponse.credentials?.[0]
            ?.credential as string;
        return { sessionId: offer.body.session, credential };
    }

    async function credentialStatus(credential: string): Promise<number> {
        const { idx, uri } = (
            decodeJwt(credential.split("~")[0]) as {
                status: { status_list: { idx: number; uri: string } };
            }
        ).status.status_list;
        const list = await app
            .get(DataSource)
            .getRepository(StatusListEntity)
            .findOneByOrFail({ id: uri.split("/").at(-1)! });
        return list.elements[idx];
    }

    async function useTrustedProvider(
        options: { revocationCertificates?: X509Certificate[] } = {},
    ) {
        const trust = await configureTrustedAttestationProvider(
            app,
            authToken,
            options,
        );
        provider = trust.provider;
        restore = trust.restore;
    }

    test("revokes the credential once the wallet unit is revoked and tells the webhook", async () => {
        await useTrustedProvider();
        serveStatusList(await walletUnitStatusList(provider, false));
        const { sessionId, credential } = await issue();

        const records = app.get(DataSource).getRepository(CredentialWalletUnit);
        const { exp } = decodeJwt(credential.split("~")[0]);
        expect(await records.findBy({ sessionId })).toEqual([
            expect.objectContaining({
                credentialConfigurationId: configId,
                walletUnitStatusUri: STATUS_URI,
                walletUnitStatusIdx: WALLET_UNIT_IDX,
                // The check ends when the credential expires.
                credentialExpiresAt: exp ? new Date(exp * 1000) : null,
            }),
        ]);

        // Still valid: nothing changes.
        await app.get(WalletUnitStatusCheckJob).run();
        expect(await credentialStatus(credential)).toBe(0);

        // The provider revokes the wallet unit.
        nock.cleanAll();
        app.get(StatusListVerifierService).clearCache();
        serveStatusList(await walletUnitStatusList(provider, true));
        let delivered: Record<string, unknown> | undefined;
        const webhook = nock(HOST)
            .post("/revoked", (body) => {
                delivered = body;
                return true;
            })
            .reply(200);

        await app.get(WalletUnitStatusCheckJob).run();

        expect(await credentialStatus(credential)).toBe(1);
        // The webhook is stored with the revocation and sent right after.
        await vi.waitFor(() => expect(webhook.isDone()).toBe(true));
        expect(delivered).toEqual({
            event_id: expect.any(String),
            sequence: expect.any(Number),
            occurredAt: expect.any(String),
            type: "credentials.revoked",
            status: "revoked",
            reason: "wallet_unit_revoked",
            session: sessionId,
            reference: "order-4711",
            credentialConfigurationId: configId,
            statusEntries: [
                expect.objectContaining({ idx: expect.any(Number) }),
            ],
        });
        expect(await records.findBy({ sessionId })).toEqual([]);
    });

    test("sends no revocation webhook when the configuration's endpoint leaves the event out, also not to the offer's endpoint", async () => {
        const call = (method: "post" | "patch", path: string) =>
            request(app.getHttpServer())
                [method](`/issuer/webhook-endpoints${path}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        await call("post", "")
            .send({
                id: "offer-events",
                name: "Offer events",
                url: `${HOST}/offer-revoked`,
                auth: { type: "none" },
            })
            .expect(201);
        await call("patch", "/wallet-unit-events")
            .send({ events: ["session.fetched"] })
            .expect(200);
        try {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, false));
            const { credential } = await issue("attestation", configId, {
                webhookEndpointId: "offer-events",
            });

            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            serveStatusList(await walletUnitStatusList(provider, true));
            const configured = nock(HOST).post("/revoked").reply(200);
            const offer = nock(HOST).post("/offer-revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
            expect(configured.isDone()).toBe(false);
            expect(offer.isDone()).toBe(false);
        } finally {
            await call("patch", "/wallet-unit-events")
                .send({ events: null })
                .expect(200);
        }
    });

    // A list signed under a retired revocation key decides nothing: it
    // rejects the key attestation at issuance and revokes nothing later.
    const outdatedSignerAnswer = `Status list JWT signature verification failed - certificate chain is not valid: ${certificateFailure("Signing", "expired")}`;

    test("rejects a key attestation whose status list is signed under an expired revocation certificate", async () => {
        const expired = await generateSelfSignedCertificate(
            periodsOutside.expired(),
        );
        await useTrustedProvider({
            revocationCertificates: [expired.certificate],
        });
        serveStatusList(await walletUnitStatusList(expired, false));

        const error = await issue().then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (e: Openid4vciRetrieveCredentialsError) =>
                e.response.credentialErrorResponseResult?.data,
        );
        expect(error).toEqual({
            error: "invalid_proof",
            error_description: expect.stringContaining(outdatedSignerAnswer),
        });
    });

    test("revokes nothing from a list signed under an expired revocation certificate", async () => {
        const current = await generateSelfSignedCertificate();
        const expired = await generateSelfSignedCertificate(
            periodsOutside.expired(),
        );
        await useTrustedProvider({
            revocationCertificates: [current.certificate, expired.certificate],
        });
        serveStatusList(await walletUnitStatusList(current, false));
        const { sessionId, credential } = await issue();

        // The wallet unit is revoked in a list signed with the expired key.
        nock.cleanAll();
        app.get(StatusListVerifierService).clearCache();
        serveStatusList(await walletUnitStatusList(expired, true));
        const webhook = nock(HOST).post("/revoked").reply(200);

        await app.get(WalletUnitStatusCheckJob).run();

        expect(await credentialStatus(credential)).toBe(0);
        expect(webhook.isDone()).toBe(false);
        // Still followed: the next run reads the list again, and revokes
        // once the provider signs it under its current certificate.
        expect(
            await app
                .get(DataSource)
                .getRepository(CredentialWalletUnit)
                .findBy({ sessionId }),
        ).toHaveLength(1);
        nock.cleanAll();
        app.get(StatusListVerifierService).clearCache();
        serveStatusList(await walletUnitStatusList(current, true));
        nock(HOST).post("/revoked").reply(200);

        await app.get(WalletUnitStatusCheckJob).run();

        expect(await credentialStatus(credential)).toBe(1);
    });

    test("records the wallet unit of a jwt proof's key attestation", async () => {
        await useTrustedProvider();
        serveStatusList(await walletUnitStatusList(provider, false));
        const { sessionId } = await issue("jwt");

        expect(
            await app
                .get(DataSource)
                .getRepository(CredentialWalletUnit)
                .findBy({ sessionId }),
        ).toEqual([
            expect.objectContaining({ walletUnitStatusIdx: WALLET_UNIT_IDX }),
        ]);
    });

    test.each(["attestation", "jwt"] as const)(
        "issues nothing for a wallet unit that is already revoked (%s)",
        async (proofType) => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, true));

            const error = await issue(proofType).then(
                () => {
                    throw new Error("Expected the credential request to fail");
                },
                (e: Openid4vciRetrieveCredentialsError) =>
                    e.response.credentialErrorResponseResult?.data,
            );
            expect(error).toEqual({
                error: "invalid_proof",
                error_description:
                    "Key attestation is not valid: Invalid/Revoked",
            });
        },
    );

    describe("with a TS3 1.5 key attestation (key_storage_status)", () => {
        test.each(["attestation", "jwt"] as const)(
            "records key_storage_status.status and revokes with it (%s)",
            async (proofType) => {
                await useTrustedProvider();
                serveStatusList(await walletUnitStatusList(provider, false));
                const { sessionId, credential } = await issue(
                    proofType,
                    configId,
                    { ts3: true },
                );

                const records = app
                    .get(DataSource)
                    .getRepository(CredentialWalletUnit);
                expect(await records.findBy({ sessionId })).toEqual([
                    expect.objectContaining({
                        walletUnitStatusUri: STATUS_URI,
                        walletUnitStatusIdx: WALLET_UNIT_IDX,
                    }),
                ]);

                nock.cleanAll();
                app.get(StatusListVerifierService).clearCache();
                serveStatusList(await walletUnitStatusList(provider, true));
                nock(HOST).post("/revoked").reply(200);

                await app.get(WalletUnitStatusCheckJob).run();

                expect(await credentialStatus(credential)).toBe(1);
            },
        );

        test("issues nothing when the key storage is already revoked", async () => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, true));

            const error = await issue("attestation", configId, {
                ts3: true,
            }).then(
                () => {
                    throw new Error("Expected the credential request to fail");
                },
                (e: Openid4vciRetrieveCredentialsError) =>
                    e.response.credentialErrorResponseResult?.data,
            );
            expect(error).toEqual({
                error: "invalid_proof",
                error_description:
                    "Key attestation is not valid: Invalid/Revoked",
            });
        });
    });

    /**
     * TS3 2.4.1 requires `client_status` in the WIA and `key_storage_status`
     * in the KA; OpenID4VCI 1.0 makes the status optional. strict refuses an
     * attestation that names no status entry, best_effort accepts it.
     */
    describe("an attestation without status entry", () => {
        async function setStatusCheckMode(mode: "strict" | "best_effort") {
            const current = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...current.body,
                    walletAttestationStatusCheckMode: mode,
                })
                .expect(201);
        }
        const records = () =>
            app.get(DataSource).getRepository(CredentialWalletUnit);

        test.each(["attestation", "jwt"] as const)(
            "strict refuses a key attestation without key_storage_status or status with invalid_proof (%s)",
            async (proofType) => {
                await useTrustedProvider();
                await setStatusCheckMode("strict");

                const error = await issue(proofType, configId, {
                    keyStatus: "none",
                }).then(
                    () => {
                        throw new Error(
                            "Expected the credential request to fail",
                        );
                    },
                    (e: Openid4vciRetrieveCredentialsError) =>
                        e.response.credentialErrorResponseResult?.data,
                );
                expect(error).toEqual({
                    error: "invalid_proof",
                    error_description:
                        "Key attestation names no status entry: a status_list or identifier_list in key_storage_status.status or status is required",
                });
            },
        );

        test("strict accepts a key attestation whose entry is only in the top-level status", async () => {
            await useTrustedProvider();
            await setStatusCheckMode("strict");
            serveStatusList(await walletUnitStatusList(provider, false));

            const { sessionId } = await issue("attestation", configId);

            expect(await records().findBy({ sessionId })).toEqual([
                expect.objectContaining({
                    attestationKind: "key",
                    walletUnitStatusUri: STATUS_URI,
                    walletUnitStatusIdx: WALLET_UNIT_IDX,
                }),
            ]);
        });

        test("best_effort issues for a key attestation without status and follows nothing", async () => {
            await useTrustedProvider();
            await setStatusCheckMode("best_effort");

            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { keyStatus: "none" },
            );

            expect(credential).toEqual(expect.any(String));
            expect(await records().findBy({ sessionId })).toEqual([]);
        });

        test("strict refuses a wallet attestation without client_status or status with invalid_client", async () => {
            await useTrustedProvider();
            await setStatusCheckMode("strict");

            await expect(
                issue("attestation", configId, {
                    ts3: true,
                    walletAttestation: true,
                    walletStatus: "none",
                }),
            ).rejects.toMatchObject({
                errorResponse: {
                    error: "invalid_client",
                    error_description:
                        "Wallet attestation names no status entry: a status_list or identifier_list in client_status.status or status is required",
                },
            });
        });

        test("best_effort accepts a wallet attestation without client_status and follows only the key attestation", async () => {
            await useTrustedProvider();
            await setStatusCheckMode("best_effort");
            serveStatusList(await walletUnitStatusList(provider, false));

            const { sessionId } = await issue("attestation", configId, {
                ts3: true,
                walletAttestation: true,
                walletStatus: "none",
            });

            expect(await records().findBy({ sessionId })).toEqual([
                expect.objectContaining({
                    attestationKind: "key",
                    walletUnitStatusUri: STATUS_URI,
                    walletUnitStatusIdx: WALLET_UNIT_IDX,
                }),
            ]);
        });
    });

    describe("without a required key attestation", () => {
        const walletOnlyId = `pid-wallet-attestation-${Date.now()}`;
        const api = (method: "get" | "post" | "delete", path: string) =>
            request(app.getHttpServer())
                [method](path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);

        test("follows the wallet attestation alone, which the built-in server must then require", async () => {
            await useTrustedProvider();
            const { body: issuance } = await api("get", "/issuer/config");
            const { body: stored } = await api(
                "get",
                `/issuer/credentials/${configId}`,
            );
            const {
                tenantId: _t,
                tenant: _tenant,
                version: _v,
                ...base
            } = stored;
            const { keyAttestationsRequired: _k, ...config } = base.config;
            const walletOnly = { ...base, id: walletOnlyId, config };
            const requireWalletAttestation = (required: boolean) =>
                api("post", "/issuer/config").send({
                    authorizationServers: issuance.authorizationServers.map(
                        (server: { type: string }) =>
                            server.type === "built-in"
                                ? {
                                      ...server,
                                      walletAttestationRequired: required,
                                      // The only lists that name the provider.
                                      walletProviderTrustLists:
                                          issuance.walletProviderTrustLists,
                                  }
                                : server,
                    ),
                    walletProviderTrustLists: [],
                });

            try {
                await requireWalletAttestation(false).expect(201);
                const refused = await api("post", "/issuer/credentials")
                    .send(walletOnly)
                    .expect(400);
                expect(refused.body.message).toContain(
                    "revokeWithWalletUnit needs an attestation",
                );

                // An import stores it, but its plan warns.
                const planned = async (
                    kind: string,
                    source: string,
                    id: string,
                    change: Record<string, unknown>,
                ) => {
                    const { $schema, metadata, spec } = (
                        await api(
                            "get",
                            `/config-bundles/resources/${kind}/${source}/document`,
                        ).expect(200)
                    ).body;
                    const document = {
                        $schema,
                        metadata,
                        spec: { ...spec, ...change },
                    };
                    const { body: plan } = await api(
                        "post",
                        "/config-bundles/plan?mode=upsert",
                    )
                        .send({
                            manifest: {
                                format: "eudiplo.config-bundle",
                                formatVersion: 2,
                                sourceVersion: "e2e",
                                exportedAt: new Date(0).toISOString(),
                                tenant: "e2e",
                                resources: [
                                    {
                                        kind,
                                        id,
                                        $schema,
                                        path: `${id}.json`,
                                        sha256: createHash("sha256")
                                            .update(JSON.stringify(document))
                                            .digest("hex"),
                                        ownership: "unmanaged",
                                        generation: metadata.generation,
                                    },
                                ],
                                assets: [],
                                requirements: [],
                                warnings: [],
                                counts: { resources: 1, assets: 0 },
                            },
                            documents: [document],
                            assets: [],
                        })
                        .expect(201);
                    return plan;
                };
                const notFollowed = expect.objectContaining({
                    code: "WALLET_UNIT_NOT_FOLLOWED",
                    severity: "warning",
                    resource: { kind: "CredentialConfig", id: walletOnlyId },
                });
                const plan = await planned(
                    "CredentialConfig",
                    configId,
                    walletOnlyId,
                    { id: walletOnlyId, config },
                );
                expect(plan.applicable).toBe(true);
                expect(plan.items[0].issues).toContainEqual(notFollowed);

                await requireWalletAttestation(true).expect(201);
                await api("post", "/issuer/credentials")
                    .send(walletOnly)
                    .expect(201);
                const kept = await requireWalletAttestation(false).expect(400);
                expect(kept.body.message).toContain(walletOnlyId);
                expect(kept.body.message).not.toContain(configId);
                const { body: current } = await api("get", "/issuer/config");
                // The bundle leaves the credential configuration out.
                const issuancePlan = await planned(
                    "IssuanceConfig",
                    "issuance",
                    "issuance",
                    {
                        authorizationServers: current.authorizationServers.map(
                            (server: object) => ({
                                ...server,
                                walletAttestationRequired: false,
                            }),
                        ),
                    },
                );
                expect(issuancePlan.items[0].issues).toContainEqual(
                    notFollowed,
                );

                serveStatusList(await walletUnitStatusList(provider, false));
                const { sessionId, credential } = await issue(
                    "none",
                    walletOnlyId,
                    { walletAttestation: true },
                );
                expect(
                    await app
                        .get(DataSource)
                        .getRepository(CredentialWalletUnit)
                        .findBy({ sessionId }),
                ).toEqual([
                    expect.objectContaining({
                        attestationKind: "wallet",
                        walletUnitStatusIdx: WALLET_INSTANCE_IDX,
                    }),
                ]);

                nock.cleanAll();
                app.get(StatusListVerifierService).clearCache();
                serveStatusList(
                    await walletUnitStatusList(provider, [WALLET_INSTANCE_IDX]),
                );
                nock(HOST).post("/revoked").reply(200);
                await app.get(WalletUnitStatusCheckJob).run();
                expect(await credentialStatus(credential)).toBe(1);
            } finally {
                await api("delete", `/issuer/credentials/${walletOnlyId}`);
                await api("post", "/issuer/config")
                    .send({
                        authorizationServers: issuance.authorizationServers,
                        walletProviderTrustLists:
                            issuance.walletProviderTrustLists,
                    })
                    .expect(201);
            }
        });
    });

    describe("with a TS3 1.5 wallet attestation at the token endpoint", () => {
        test("records the wallet instance and revokes the credential once it is revoked", async () => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, false));
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { ts3: true, walletAttestation: true },
            );

            const records = app
                .get(DataSource)
                .getRepository(CredentialWalletUnit);
            expect(
                (await records.findBy({ sessionId }))
                    .map((record) => [
                        record.attestationKind,
                        record.walletUnitStatusIdx,
                        record.walletUnitCertificates,
                    ])
                    .sort(),
            ).toEqual([
                [
                    "key",
                    WALLET_UNIT_IDX,
                    [provider.certificate.toString("base64")],
                ],
                [
                    "wallet",
                    WALLET_INSTANCE_IDX,
                    [provider.certificate.toString("base64")],
                ],
            ]);
            const { idx: credentialIdx } = (
                decodeJwt(credential.split("~")[0]) as {
                    status: { status_list: { idx: number } };
                }
            ).status.status_list;

            // Only the wallet instance is revoked, the key storage is not.
            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            serveStatusList(
                await walletUnitStatusList(provider, [WALLET_INSTANCE_IDX]),
            );
            let delivered: Record<string, unknown> | undefined;
            nock(HOST)
                .post("/revoked", (body) => {
                    delivered = body;
                    return true;
                })
                .reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
            await vi.waitFor(() => expect(delivered).toBeDefined());
            expect(delivered).toMatchObject({
                reason: "wallet_unit_revoked",
                session: sessionId,
                statusEntries: [
                    expect.objectContaining({ idx: credentialIdx }),
                ],
            });
            expect(await records.findBy({ sessionId })).toEqual([]);
        });

        test("refuses the token for a wallet instance that is already revoked", async () => {
            await useTrustedProvider();
            serveStatusList(
                await walletUnitStatusList(provider, [WALLET_INSTANCE_IDX]),
            );

            await expect(
                issue("attestation", configId, {
                    ts3: true,
                    walletAttestation: true,
                }),
            ).rejects.toMatchObject({
                errorResponse: {
                    error: "invalid_client",
                    error_description:
                        expect.stringContaining("Invalid/Revoked"),
                },
            });
        });
    });

    describe("through identifier lists (ETSI TS 119 472-1 EAA-6.2.10.1-16)", () => {
        const records = () =>
            app.get(DataSource).getRepository(CredentialWalletUnit);

        /**
         * Serve the provider's lists before issuance: its status list, with
         * nothing revoked, and its identifier list, listing `revoked`.
         */
        async function list(revoked: Uint8Array[]) {
            serveStatusList(await walletUnitStatusList(provider, false));
            serveIdentifierList(
                await walletUnitIdentifierList(provider, revoked),
            );
        }

        /**
         * Serve the lists anew after issuance, when the trust list is no
         * longer fetched.
         */
        async function relist(revoked: Uint8Array[]) {
            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            await list(revoked);
        }

        test.each(["attestation", "jwt"] as const)(
            "records a key attestation that names only an identifier list and revokes with it (%s)",
            async (proofType) => {
                await useTrustedProvider();
                await list([]);
                const { sessionId, credential } = await issue(
                    proofType,
                    configId,
                    { ts3: true, keyStatus: "identifierList" },
                );

                expect(await records().findBy({ sessionId })).toEqual([
                    expect.objectContaining({
                        attestationKind: "key",
                        walletUnitStatusUri: null,
                        walletUnitStatusIdx: null,
                        walletUnitIdentifierListUri: IDS_URI,
                        walletUnitIdentifierListId:
                            Buffer.from(KEY_STORAGE_ID).toString("base64url"),
                    }),
                ]);

                // Another identifier is listed: nothing changes.
                await relist([WALLET_INSTANCE_ID]);
                await app.get(WalletUnitStatusCheckJob).run();
                expect(await credentialStatus(credential)).toBe(0);

                await relist([KEY_STORAGE_ID]);
                let delivered: Record<string, unknown> | undefined;
                nock(HOST)
                    .post("/revoked", (body) => {
                        delivered = body;
                        return true;
                    })
                    .reply(200);

                await app.get(WalletUnitStatusCheckJob).run();

                expect(await credentialStatus(credential)).toBe(1);
                await vi.waitFor(() => expect(delivered).toBeDefined());
                expect(delivered).toMatchObject({
                    reason: "wallet_unit_revoked",
                    session: sessionId,
                });
                expect(await records().findBy({ sessionId })).toEqual([]);
            },
        );

        test("revokes with a wallet attestation that names only an identifier list", async () => {
            await useTrustedProvider();
            await list([]);
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                {
                    ts3: true,
                    walletAttestation: true,
                    walletStatus: "identifierList",
                },
            );

            expect(
                (await records().findBy({ sessionId }))
                    .map((record) => [
                        record.attestationKind,
                        record.walletUnitStatusIdx,
                        record.walletUnitIdentifierListId,
                    ])
                    .sort(),
            ).toEqual([
                ["key", WALLET_UNIT_IDX, null],
                [
                    "wallet",
                    null,
                    Buffer.from(WALLET_INSTANCE_ID).toString("base64url"),
                ],
            ]);

            // Only the wallet instance is listed; the key storage's status
            // list entry stays valid.
            await relist([WALLET_INSTANCE_ID]);
            nock(HOST).post("/revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
            expect(await records().findBy({ sessionId })).toEqual([]);
        });

        test("follows both mechanisms of an attestation that names both", async () => {
            await useTrustedProvider();
            await list([]);
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { ts3: true, keyStatus: "both" },
            );

            expect(await records().findBy({ sessionId })).toEqual([
                expect.objectContaining({
                    walletUnitStatusUri: STATUS_URI,
                    walletUnitStatusIdx: WALLET_UNIT_IDX,
                    walletUnitIdentifierListUri: IDS_URI,
                }),
            ]);

            // The status list entry stays valid; the identifier list lists it.
            await relist([KEY_STORAGE_ID]);
            nock(HOST).post("/revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
        });

        test("revokes nothing from an identifier list not signed by the provider", async () => {
            await useTrustedProvider();
            await list([]);
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { ts3: true, keyStatus: "identifierList" },
            );

            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            const other = await generateSelfSignedCertificate();
            serveIdentifierList(
                await walletUnitIdentifierList(other, [KEY_STORAGE_ID]),
            );

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(0);
            // Still followed: the next run tries again.
            expect(await records().findBy({ sessionId })).toHaveLength(1);
        });

        test("revokes nothing from an identifier list signed under an expired revocation certificate", async () => {
            const current = await generateSelfSignedCertificate();
            const expired = await generateSelfSignedCertificate(
                periodsOutside.expired(),
            );
            await useTrustedProvider({
                revocationCertificates: [
                    current.certificate,
                    expired.certificate,
                ],
            });
            serveIdentifierList(await walletUnitIdentifierList(current, []));
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { ts3: true, keyStatus: "identifierList" },
            );

            // The key storage is listed in a list signed with the expired key.
            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            serveIdentifierList(
                await walletUnitIdentifierList(expired, [KEY_STORAGE_ID]),
            );
            const webhook = nock(HOST).post("/revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(0);
            expect(webhook.isDone()).toBe(false);
            // Still followed: the next run reads the list again, and revokes
            // once the provider signs it under its current certificate.
            expect(await records().findBy({ sessionId })).toHaveLength(1);
            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            serveIdentifierList(
                await walletUnitIdentifierList(current, [KEY_STORAGE_ID]),
            );
            nock(HOST).post("/revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
        });

        test("records the identifier list entry also when the status check is disabled, and revokes with it", async () => {
            await useTrustedProvider();
            const current = await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            await request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...current.body,
                    walletAttestationStatusCheckMode: "disabled",
                })
                .expect(201);
            // No list is served: issuance does not read it.
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                { ts3: true, keyStatus: "identifierList" },
            );

            expect(await records().findBy({ sessionId })).toEqual([
                expect.objectContaining({
                    attestationKind: "key",
                    walletUnitStatusUri: null,
                    walletUnitStatusIdx: null,
                    walletUnitIdentifierListUri: IDS_URI,
                    walletUnitIdentifierListId:
                        Buffer.from(KEY_STORAGE_ID).toString("base64url"),
                }),
            ]);

            // The background check follows the entry all the same.
            await relist([KEY_STORAGE_ID]);
            nock(HOST).post("/revoked").reply(200);

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(1);
            expect(await records().findBy({ sessionId })).toEqual([]);
        });
    });

    describe("bounded by the status maintenance period (TS3 1.5 section 2.4.3)", () => {
        const expOf = (credential: string) =>
            decodeJwt(credential.split("~")[0]).exp as number;

        test("ends the credential before client_status.exp and records that expiry", async () => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, false));
            const before = Math.floor(Date.now() / 1000);
            const { sessionId, credential } = await issue(
                "attestation",
                configId,
                {
                    ts3: true,
                    walletAttestation: true,
                    walletMaintainedFor: 86400,
                },
            );
            const after = Math.floor(Date.now() / 1000);

            // The configuration gives 7 days; the wallet instance's status
            // is maintained for one.
            const exp = expOf(credential);
            expect(exp).toBeGreaterThanOrEqual(before + 86400 - 1);
            expect(exp).toBeLessThanOrEqual(after + 86400 - 1);
            const records = await app
                .get(DataSource)
                .getRepository(CredentialWalletUnit)
                .findBy({ sessionId });
            expect(
                records.map((record) => record.credentialExpiresAt?.getTime()),
            ).toEqual([exp * 1000, exp * 1000]);
        });

        test("ends the credential before key_storage_status.exp", async () => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, false));
            const before = Math.floor(Date.now() / 1000);
            const { credential } = await issue("jwt", configId, {
                ts3: true,
                keyMaintainedFor: 2 * 86400,
            });

            const after = Math.floor(Date.now() / 1000);
            expect(expOf(credential)).toBeLessThanOrEqual(
                after + 2 * 86400 - 1,
            );
            expect(expOf(credential)).toBeGreaterThanOrEqual(
                before + 2 * 86400 - 1,
            );
        });

        test("ends the credential before key_storage_status.exp of an attestation that names only an identifier list", async () => {
            await useTrustedProvider();
            serveIdentifierList(await walletUnitIdentifierList(provider, []));
            const before = Math.floor(Date.now() / 1000);
            const { credential } = await issue("jwt", configId, {
                ts3: true,
                keyStatus: "identifierList",
                keyMaintainedFor: 2 * 86400,
            });

            const after = Math.floor(Date.now() / 1000);
            expect(expOf(credential)).toBeLessThanOrEqual(
                after + 2 * 86400 - 1,
            );
            expect(expOf(credential)).toBeGreaterThanOrEqual(
                before + 2 * 86400 - 1,
            );
        });

        test("does not bound a configuration that does not follow the wallet unit", async () => {
            await useTrustedProvider();
            serveStatusList(await walletUnitStatusList(provider, false));
            const before = Math.floor(Date.now() / 1000);
            const { credential } = await issue("attestation", plainConfigId, {
                ts3: true,
                walletAttestation: true,
                walletMaintainedFor: 86400,
            });

            expect(expOf(credential)).toBeGreaterThanOrEqual(
                before + 7 * 86400,
            );
        });

        test.each([
            [
                "key_storage_status.exp",
                { keyMaintainedFor: -60 },
                "credential_request_denied",
            ],
            [
                "client_status.exp",
                { walletAttestation: true, walletMaintainedFor: -60 },
                "credential_request_denied",
            ],
        ] as const)(
            "refuses the credential when %s has passed",
            async (claim, periods, error) => {
                await useTrustedProvider();
                serveStatusList(await walletUnitStatusList(provider, false));

                const response = await issue("attestation", configId, {
                    ts3: true,
                    ...periods,
                }).then(
                    () => {
                        throw new Error(
                            "Expected the credential request to fail",
                        );
                    },
                    (e: Openid4vciRetrieveCredentialsError) =>
                        e.response.credentialErrorResponseResult?.data,
                );
                expect(response).toEqual({
                    error,
                    error_description: expect.stringContaining(
                        claim.split(".")[0],
                    ),
                });
            },
        );
    });

    test("stops following the wallet unit once the configuration turns it off", async () => {
        await useTrustedProvider();
        serveStatusList(await walletUnitStatusList(provider, false));
        const { sessionId, credential } = await issue();
        await request(app.getHttpServer())
            .patch(`/issuer/credentials/${configId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ revokeWithWalletUnit: false })
            .expect(200);
        try {
            nock.cleanAll();
            app.get(StatusListVerifierService).clearCache();
            serveStatusList(await walletUnitStatusList(provider, true));

            await app.get(WalletUnitStatusCheckJob).run();

            expect(await credentialStatus(credential)).toBe(0);
            expect(
                await app
                    .get(DataSource)
                    .getRepository(CredentialWalletUnit)
                    .findBy({ sessionId }),
            ).toEqual([]);
        } finally {
            await request(app.getHttpServer())
                .patch(`/issuer/credentials/${configId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ revokeWithWalletUnit: true })
                .expect(200);
        }
    });

    test("checks the key attestation of every configuration, but records only those that follow the wallet unit", async () => {
        await useTrustedProvider();
        serveStatusList(await walletUnitStatusList(provider, false));
        const { sessionId } = await issue("attestation", plainConfigId);
        expect(
            await app
                .get(DataSource)
                .getRepository(CredentialWalletUnit)
                .findBy({ sessionId }),
        ).toEqual([]);

        nock.cleanAll();
        app.get(StatusListVerifierService).clearCache();
        serveStatusList(await walletUnitStatusList(provider, true));
        const error = await issue("attestation", plainConfigId).then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (e: Openid4vciRetrieveCredentialsError) =>
                e.response.credentialErrorResponseResult?.data,
        );
        expect(error).toMatchObject({ error: "invalid_proof" });
    });
});
