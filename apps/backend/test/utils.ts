import crypto from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, TestingModule } from "@nestjs/testing";
import { CallbackContext } from "@openid4vc/oauth2";
import { ResolvedOpenid4vpAuthorizationRequest } from "@openid4vc/openid4vp";
import { digest, ES256, ES384, ES512 } from "@owf/crypto";
import { Jwk, type SignJwsCallback } from "@owf/jose";
import {
    CoseKey,
    DeviceKey,
    DeviceRequest,
    DocRequest,
    Holder,
    Issuer,
    IssuerAuth,
    IssuerSigned,
    ItemsRequest,
    ProtectedHeaders,
    SessionTranscript,
    SignatureAlgorithm,
    UnprotectedHeaders,
} from "@owf/mdoc";
import { X509Certificate } from "@peculiar/x509";
import { KbJwtPayload } from "@sd-jwt/core";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import {
    calculateJwkThumbprint,
    compactVerify,
    decodeJwt,
    EncryptJWT,
    exportJWK,
    importJWK,
    importX509,
    JWK,
} from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { AllExceptionsFilter } from "../src/all-exceptions.filter.js";
import { AppModule } from "../src/app.module.js";
import { Role } from "../src/auth/roles/role.enum.js";
import {
    type KmsSigningAlg,
    signingAlgSpec,
} from "../src/crypto/key/domain/signing-algs.js";
import { KeyChainImportDto } from "../src/crypto/key/dto/key-chain-import.dto.js";
import { KeyChainService } from "../src/crypto/key/key-chain.service.js";
import { RegisterEventEntity } from "../src/event-register/entities/register-event.entity.js";
import { CredentialConfigCreate } from "../src/issuer/configuration/credentials/dto/credential-config-create.dto.js";
import { IssuanceDto } from "../src/issuer/configuration/issuance/dto/issuance.dto.js";
import { CreateWebhookEndpointDto } from "../src/issuer/configuration/webhook-endpoint/dto/create-webhook-endpoint.dto.js";
import { StatusListService } from "../src/issuer/status-list/status-list.service.js";
import { TrustListCreateDto } from "../src/issuer/trust-list/dto/trust-list-create.dto.js";
import {
    configureBodyParsers,
    securityHeadersOptions,
} from "../src/main.helpers.js";
import { createAppValidationPipe } from "../src/shared/common/zod/zod-schema.util.js";
import { PresentationRequest } from "../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { PresentationConfigCreateDto } from "../src/verifier/presentations/dto/presentation-config-create.dto.js";
import { DEVICE_JWK, mdocContext } from "./utils-mdoc.js";

export function readConfig<T>(path: string): T {
    const input = JSON.parse(readFileSync(path, "utf-8"));
    if (!input.spec || typeof input.spec !== "object") {
        return input as T;
    }

    const spec = structuredClone(input.spec);
    if (spec.keySource?.type === "private-jwk") {
        spec.key = spec.keySource.jwk;
        delete spec.keySource;
    }
    return spec as T;
}

/** COSE header parameter `x5chain` (RFC 9360, label 33). */
const COSE_X5CHAIN = 33;

/**
 * The IssuerSigned with `x5chain` moved from the unprotected into the
 * protected header of its IssuerAuth, signed again with `signingKey`.
 */
async function withProtectedX5chain(
    issuerSigned: IssuerSigned,
    signingKey: CoseKey,
): Promise<IssuerSigned> {
    const built = issuerSigned.issuerAuth;
    const protectedHeaders = new Map<number, unknown>(
        built.protectedHeaders.headers as unknown as Map<number, unknown>,
    );
    const unprotectedHeaders = new Map<number, unknown>(
        built.unprotectedHeaders.headers as unknown as Map<number, unknown>,
    );
    protectedHeaders.set(COSE_X5CHAIN, unprotectedHeaders.get(COSE_X5CHAIN));
    unprotectedHeaders.delete(COSE_X5CHAIN);
    const issuerAuth = await IssuerAuth.create({
        payload: built.mobileSecurityObject,
        protectedHeaders: ProtectedHeaders.create({ protectedHeaders }),
        unprotectedHeaders: UnprotectedHeaders.create({
            unprotectedHeaders: unprotectedHeaders as unknown as Parameters<
                typeof UnprotectedHeaders.create
            >[0]["unprotectedHeaders"],
        }),
    }).sign(
        { signingKey, algorithm: SignatureAlgorithm.ES256 },
        { sign: mdocContext.cose.sign1.sign },
    );
    return IssuerSigned.create({
        issuerNamespaces: issuerSigned.issuerNamespaces,
        issuerAuth,
    });
}

export async function prepareMdocPresentation(
    nonce: string,
    privateKey: CryptoKey,
    /** PEM of the signing certificate, or the x5chain, signing certificate first. */
    issuerCert: string | string[],
    clientId: string,
    responseUri: string,
    responseMode: string = "direct_post.jwt",
    jwkThumbprint?: Uint8Array,
    mdocStatus?: {
        statusList: {
            idx: number;
            uri: string;
        };
    },
    /** Elements the wallet discloses; `[]` presents the credential only. */
    disclosedElements = [
        "given_name",
        "family_name",
        "first_name",
        "last_name",
    ],
    /**
     * Document type, also the namespace of the elements. Default: the EU PID,
     * to match the pid-de fixture.
     */
    docType = "eu.europa.ec.eudi.pid.1",
    /**
     * Put `x5chain` in the protected header of the IssuerAuth instead of
     * the unprotected one (ETSI TS 119 472-1 QEAA-6.6.2-04).
     */
    protectedX5chain = false,
) {
    const namespace = docType;

    const issuer = new Issuer(docType, mdocContext);

    const signed = new Date();
    const validFrom = new Date(signed);
    const validUntil = new Date(signed);
    validUntil.setFullYear(signed.getFullYear() + 30);

    // Add claims with the correct names expected by the DCQL query
    issuer.addIssuerNamespace(namespace, {
        given_name: "First",
        family_name: "Last",
        first_name: "First", // Keep for backward compatibility
        last_name: "Last", // Keep for backward compatibility
        // A CBOR map, as the PID Rulebook defines place_of_birth.
        place_of_birth: new Map([
            ["locality", "Berlin"],
            ["country", "DE"],
        ]),
    });

    //TODO: get key from eudiplo so it matches with the trust list
    const key = await exportJWK(privateKey);

    const issuerSigned = await issuer.sign({
        signingKey: CoseKey.fromJwk(key as Jwk),
        certificates: [issuerCert]
            .flat()
            .map((pem) => new Uint8Array(new X509Certificate(pem).rawData)),
        algorithm: SignatureAlgorithm.ES256,
        digestAlgorithm: "SHA-256",
        deviceKeyInfo: { deviceKey: DeviceKey.fromJwk(DEVICE_JWK) },
        validityInfo: { signed, validFrom, validUntil },
        status: mdocStatus,
    });

    const encodedIssuerSigned = (
        protectedX5chain
            ? await withProtectedX5chain(
                  issuerSigned,
                  CoseKey.fromJwk(key as Jwk),
              )
            : issuerSigned
    ).encodedForOid4Vci;

    // openid4vci protocol

    const credential = IssuerSigned.fromEncodedForOid4Vci(encodedIssuerSigned);

    const deviceRequest = DeviceRequest.create({
        docRequests: [
            DocRequest.create({
                itemsRequest: ItemsRequest.create({
                    docType: docType,
                    namespaces: disclosedElements.length
                        ? {
                              [namespace]: Object.fromEntries(
                                  disclosedElements.map((name) => [name, true]),
                              ),
                          }
                        : {},
                }),
            }),
        ],
    });

    const sessionTranscript = await SessionTranscript.forOid4Vp(
        {
            protocol: "openid4vp",
            clientId,
            responseUri,
            nonce,
            responseMode,
            ...(jwkThumbprint ? { jwkThumbprint } : {}),
        },
        mdocContext,
    );

    const deviceResponse = await Holder.createDeviceResponseForDeviceRequest(
        {
            deviceRequest,
            sessionTranscript,
            documents: [
                {
                    docRequestIndex: 0,
                    issuerSigned: credential,
                    signature: {
                        signingKey: CoseKey.fromJwk({
                            ...DEVICE_JWK,
                            alg: "ES256",
                        }),
                        algorithm: SignatureAlgorithm.ES256,
                    },
                },
            ],
        },
        mdocContext,
    );

    return deviceResponse.encodedForOid4Vp;
}

/** @owf/crypto signers and key generation per JOSE algorithm. */
const OWF_ALGS = { ES256, ES384, ES512 } as const;

async function createCredential(options: {
    claims: any;
    privateKey: CryptoKey;
    x5c: string[];
    /** Algorithm of the issuer key and of the generated holder key. */
    alg: KmsSigningAlg;
    /** Added to the JWT header; without `x5c`, no x5c header is set. */
    header?: Record<string, unknown>;
    /** Claims issued as selective disclosures; without it, none are. */
    disclosureFrame?: Record<string, unknown>;
}) {
    //create keypair for holder
    const { privateKeyHolder, publicKeyHolder } = await OWF_ALGS[options.alg]
        .generateKeyPair()
        .then((keyPair) => ({
            privateKeyHolder: keyPair.privateKey,
            publicKeyHolder: keyPair.publicKey,
        }));

    const sdjwt = new SdJwtVcInstance({
        signer: async (data: string) => {
            const encoder = new TextEncoder();
            const signature = await globalThis.crypto.subtle.sign(
                { name: "ECDSA", hash: signingAlgSpec(options.alg).hash },
                options.privateKey,
                encoder.encode(data),
            );

            return btoa(String.fromCodePoint(...new Uint8Array(signature)))
                .replaceAll("+", "-")
                .replaceAll("/", "_")
                .replace(/=+$/, ""); // Convert to base64url format
        },
        signAlg: options.alg,
        hasher: digest,
        loadTypeMetadataFormat: true,
        saltGenerator: (length: number) =>
            crypto.randomBytes(length).toString("base64url"),
    });

    return sdjwt
        .issue(
            {
                ...options.claims,
                cnf: { jwk: publicKeyHolder },
            },
            options.disclosureFrame as any,
            {
                header: {
                    ...(options.x5c.length > 0 ? { x5c: options.x5c } : {}),
                    ...options.header,
                },
            },
        )
        .then((credential) => ({
            credential,
            privateKey: privateKeyHolder,
        }));
}

export async function preparePresentation(
    kb: Omit<KbJwtPayload, "sd_hash">,
    privateKey: CryptoKey,
    x5c: string[],
    statusListService: StatusListService,
    credentialConfigId: string,
    sessionId = "1",
    /** Algorithm of `privateKey`; the holder key and KB-JWT use the same. */
    alg: KmsSigningAlg = "ES256",
    /**
     * Extra issuer JWT header parameters and claims, for example `kid` and
     * `iss` of a federation issuer. `withStatus: false` issues the
     * credential without a status list entry. `disclosureFrame` issues
     * claims as selective disclosures, and `presentationFrame` names the
     * ones the wallet discloses besides `birthdate` and `address.locality`.
     */
    extra: {
        header?: Record<string, unknown>;
        claims?: Record<string, unknown>;
        withStatus?: boolean;
        disclosureFrame?: Record<string, unknown>;
        presentationFrame?: Record<string, unknown>;
    } = {},
) {
    // createEntry returns `{ status: { status_list } }`, so it is spread into
    // the claims to put `status_list` at `status.status_list`.
    const status =
        extra.withStatus === false
            ? {}
            : await statusListService.createEntry(
                  { tenantId: "root", id: sessionId } as any,
                  credentialConfigId,
              );

    const credential = await createCredential({
        claims: {
            vct: "http://localhost:3000/issuers/root/credentials-metadata/vct/pid",
            ...status,
            // Include claims that can be selectively disclosed
            birthdate: "1990-01-01",
            address: {
                locality: "Berlin",
                country: "DE",
            },
            ...extra.claims,
        },
        privateKey,
        x5c,
        alg,
        header: extra.header,
        disclosureFrame: extra.disclosureFrame,
    });

    const sdjwt = new SdJwtVcInstance({
        hasher: digest,
        kbSigner: await OWF_ALGS[alg].getSigner(credential.privateKey),
        kbSignAlg: alg,
    });
    const presentation = await sdjwt.present(
        credential.credential,
        {
            birthdate: true,
            address: {
                locality: true,
            },
            ...extra.presentationFrame,
        } as any,
        {
            kb: {
                payload: kb,
            },
        },
    );
    return presentation;
}

export const callbacks: any = {
    hash: (data, alg) =>
        crypto
            .createHash(alg.replace("-", "").toLowerCase())
            .update(typeof data === "string" ? data : new Uint8Array(data))
            .digest(),
    generateRandom: (bytes) => crypto.randomBytes(bytes),
    /* clientAuthentication: clientAuthenticationNone({
        clientId: 'some-random-client-id',
    }), */
    verifyJws: async (signer, { signingInput, signature, protectedHeader }) => {
        let jwk: Jwk;
        let publicKey: CryptoKey;
        if (signer.method === "jwk") {
            jwk = signer.publicJwk;
            publicKey = (await importJWK(jwk as JWK, signer.alg)) as CryptoKey;
        } else if (signer.method === "x5c") {
            if (signer.x5c.length === 0) {
                throw new Error("x5c header parameter is missing or empty");
            }
            const certPem = `-----BEGIN CERTIFICATE-----\n${signer.x5c[0]}\n-----END CERTIFICATE-----`;
            publicKey = await importX509(certPem, signer.alg);
            jwk = (await exportJWK(publicKey)) as Jwk;
        } else if (signer.method === "federation") {
            // The key of the signing entity, from the metadata of its entity
            // configuration, the first trust chain entry. EUDIPLO sends the
            // chain in the header, the library reads it from the payload. The
            // chain itself is not checked here.
            const trustChain =
                signer.trustChain ??
                (protectedHeader.trust_chain as string[] | undefined);
            if (!trustChain?.length) {
                throw new Error("Federation signer without trust chain");
            }
            const leaf = decodeJwt(trustChain[0]) as {
                metadata?: Record<string, { jwks?: { keys: Jwk[] } }>;
            };
            const found = Object.values(leaf.metadata ?? {})
                .flatMap((entry) => entry.jwks?.keys ?? [])
                .find((key) => key.kid === signer.kid);
            if (!found) {
                throw new Error(`No key ${signer.kid} in the trust chain`);
            }
            jwk = found;
            publicKey = (await importJWK(jwk as JWK, signer.alg)) as CryptoKey;
        } else {
            throw new Error("Signer method not supported");
        }

        try {
            await compactVerify(`${signingInput}.${signature}`, publicKey, {
                algorithms: [signer.alg],
            });
            return {
                verified: true,
                signerJwk: jwk,
            };
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (_error) {
            return {
                verified: false,
            };
        }
    },
    getX509CertificateMetadata: (
        certificate: string,
    ): {
        sanDnsNames: string[];
        sanUriNames: string[];
    } => {
        const cert1 = new crypto.X509Certificate(
            `-----BEGIN CERTIFICATE-----\n${certificate}\n-----END CERTIFICATE-----`,
        );
        const sanDnsNames = cert1
            .subjectAltName!.split(",")
            .map((name) => name.replace("DNS:", "").trim());
        const sanUriNames = [];

        return {
            sanDnsNames,
            sanUriNames,
        };
    },
} as const satisfies Partial<CallbackContext>;

/**
 * Signs with the private key of `privateJwks` that matches the `jwk` signer.
 */
export const getSignJwsCallback = (privateJwks: Jwk[]): SignJwsCallback => {
    return async (signer, { signingInputBytes }) => {
        if (signer.method !== "jwk") {
            throw new Error("Signer method not supported");
        }
        const jwk = signer.publicJwk;
        const jwkThumbprint = await calculateJwkThumbprint(
            jwk as JWK,
            "sha256",
        );
        const privateJwk = await Promise.all(
            privateJwks.map(async (candidate) =>
                (await calculateJwkThumbprint(candidate as JWK, "sha256")) ===
                jwkThumbprint
                    ? candidate
                    : undefined,
            ),
        ).then((jwks) => jwks.find((candidate) => candidate !== undefined));

        if (!privateJwk) {
            throw new Error(
                `No private key available for public jwk \n${JSON.stringify(jwk, null, 2)}`,
            );
        }

        // WebCrypto ECDSA signatures are r || s, the JWS form.
        const privateKey = (await importJWK(
            privateJwk as JWK,
            signer.alg,
        )) as CryptoKey;
        const hash = { ES256: "SHA-256", ES384: "SHA-384", ES512: "SHA-512" }[
            signer.alg
        ];
        if (!hash) {
            throw new Error(`Unsupported alg ${signer.alg}`);
        }
        const signature = await crypto.subtle.sign(
            { name: "ECDSA", hash },
            privateKey,
            signingInputBytes as Uint8Array<ArrayBuffer>,
        );

        return {
            signature: Buffer.from(signature).toString("base64url"),
            signerJwk: jwk,
        };
    };
};

/** The events the register of the tenant "root" holds for a session. */
export function registerEvents(app: INestApplication, sessionId: string) {
    return app
        .get(DataSource)
        .getRepository(RegisterEventEntity)
        .find({
            where: { tenantId: "root", sessionId },
            order: { sequence: "ASC" },
        });
}

/**
 * Creates a client with `roles` and optional configuration limits in the
 * tenant of `authToken` and returns an access token of that client.
 */
export async function clientToken(
    app: INestApplication,
    authToken: string,
    clientId: string,
    roles: Role[],
    limits: { allowedIssuanceConfigs?: string[] } = {},
): Promise<string> {
    const client = await request(app.getHttpServer())
        .post("/client")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send({ clientId, roles, ...limits })
        .expect(201);
    const response = await request(app.getHttpServer())
        .post("/api/oauth2/token")
        .trustLocalhost()
        .send({
            client_id: clientId,
            client_secret: client.body.clientSecret,
            grant_type: "client_credentials",
        })
        .expect(201);
    return response.body.access_token as string;
}

/**
 * Creates a tenant and returns the access token for a client.
 * @param app
 * @param clientId
 * @param clientSecret
 * @param tenantId - Optional tenant ID, defaults to "root"
 * @returns
 */
export async function getToken(
    app: INestApplication,
    clientId: string,
    clientSecret: string,
    tenantId = "root",
    extraRoles: Role[] = [],
) {
    // Get JWT token using client credentials
    const tokenResponse = await request(app.getHttpServer())
        .post("/api/oauth2/token")
        .trustLocalhost()
        .send({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "client_credentials",
        })
        .expect(201);
    const authToken = tokenResponse.body.access_token;
    expect(authToken).toBeDefined();

    // create tenant
    const client = await request(app.getHttpServer())
        .post("/tenant")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            id: tenantId,
            name: `${tenantId.charAt(0).toUpperCase() + tenantId.slice(1)} Tenant`,
            roles: [
                Role.Clients,
                Role.IssuanceOffer,
                Role.Issuances,
                Role.PresentationRequest,
                Role.Presentations,
                // Key chains are changed with keys:manage only.
                Role.Keys,
                ...extraRoles,
            ],
        })
        .then((res) => res.body.client);

    return request(app.getHttpServer())
        .post("/api/oauth2/token")
        .trustLocalhost()
        .send({
            client_id: client.clientId,
            client_secret: client.clientSecret,
            grant_type: "client_credentials",
        })
        .then((res) => res.body.access_token);
}

/**
 * Create a tenant whose client holds `tenant:admin` besides `roles`, and
 * return that client's access token. Uses the root client credentials.
 */
export async function getTenantAdminToken(
    app: INestApplication,
    clientId: string,
    clientSecret: string,
    tenantId: string,
    roles: Role[] = [Role.Issuances],
): Promise<string> {
    const bootstrap = await request(app.getHttpServer())
        .post("/api/oauth2/token")
        .send({
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
        })
        .expect(201);
    const tenant = await request(app.getHttpServer())
        .post("/tenant")
        .set("Authorization", `Bearer ${bootstrap.body.access_token}`)
        .send({
            id: tenantId,
            name: `${tenantId} tenant`,
            roles: [...roles, Role.TenantAdmin],
        })
        .expect(201);
    return request(app.getHttpServer())
        .post("/api/oauth2/token")
        .send({
            grant_type: "client_credentials",
            client_id: tenant.body.client.clientId,
            client_secret: tenant.body.client.clientSecret,
        })
        .expect(201)
        .then((res) => res.body.access_token);
}

export function getDefaultSecret(input: string): string {
    const pattern = /\$\{([A-Z0-9_]+)(?::([^}]*))?\}/g;
    return input.replaceAll(
        pattern,
        (fullMatch, varName: string, defVal: string) => {
            return defVal;
        },
    );
}

/**
 * Shared test context returned by setupIssuanceTestApp
 */
export interface IssuanceTestContext {
    app: INestApplication<App>;
    authToken: string;
    clientId: string;
    clientSecret: string;
}

/**
 * Sets up a complete test application with all issuance configurations.
 * This is a shared setup for all issuance-related e2e tests.
 * @param extraRoles - Roles of the tenant client besides the issuance and
 * presentation roles, for example to grant them to other clients
 * @param exceptionFilter - Registers the exception filter of bootstrap.ts,
 * so domain errors such as a missing session answer with their status
 * instead of 500
 * @param appConfigFolder - CONFIG_FOLDER of the app, for example a temporary
 * folder with a secret-policy.json. AppModule is imported statically here,
 * so setting the environment variable in the suite comes too late.
 */
export async function setupIssuanceTestApp({
    extraRoles = [],
    exceptionFilter = false,
    appConfigFolder,
}: {
    extraRoles?: Role[];
    exceptionFilter?: boolean;
    appConfigFolder?: string;
} = {}): Promise<IssuanceTestContext> {
    // Delete the database
    rmSync("../../tmp/service.db", { force: true });

    const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [
            ...(appConfigFolder
                ? [
                      ConfigModule.forRoot({
                          isGlobal: true,
                          load: [() => ({ CONFIG_FOLDER: appConfigFolder })],
                      }),
                  ]
                : []),
            AppModule,
        ],
    }).compile();

    const app = moduleFixture.createNestApplication<NestExpressApplication>();
    // As in bootstrap.ts, so that the suites run with the security headers.
    app.useSecurityHeaders(securityHeadersOptions(false));
    configureBodyParsers(app);
    app.useGlobalPipes(createAppValidationPipe());
    if (exceptionFilter) app.useGlobalFilters(new AllExceptionsFilter());

    const configService = app.get(ConfigService);
    configService.set("CONFIG_IMPORT_MODE", "disabled");
    configService.set("LOG_LEVEL", "debug");
    const clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
    const clientSecret = configService.getOrThrow<string>("AUTH_CLIENT_SECRET");

    await app.init();
    await app.listen(3000);

    const authToken = await getToken(
        app,
        clientId,
        clientSecret,
        "root",
        extraRoles,
    );

    const configFolder = resolve(__dirname + "/fixtures");

    // Create attestation key chain for credential signing
    await request(app.getHttpServer())
        .post("/key-chain/import")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            ...readConfig<KeyChainImportDto>(
                join(configFolder, "haip/key-chains/attestation.json"),
            ),
        })
        .expect(201);

    // Create the access key chain (the access certificate)
    await request(app.getHttpServer())
        .post("/key-chain/import")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            ...readConfig<KeyChainImportDto>(
                join(configFolder, "haip/key-chains/access.json"),
            ),
        })
        .expect(201);

    // Create status list key chain
    await request(app.getHttpServer())
        .post("/key-chain/import")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            ...readConfig<KeyChainImportDto>(
                join(configFolder, "haip/key-chains/status-list.json"),
            ),
        })
        .expect(201);

    // Create trust list key chain
    await request(app.getHttpServer())
        .post("/key-chain/import")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            ...readConfig<KeyChainImportDto>(
                join(configFolder, "haip/key-chains/trust-list.json"),
            ),
        })
        .expect(201);

    // Import image
    await request(app.getHttpServer())
        .post("/storage")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .attach("file", join(configFolder, "haip/images/company.png"))
        .expect(201);

    // Import issuance config (disable wallet attestation for non-OIDF tests)
    const issuanceConfig = readConfig<IssuanceDto>(
        join(configFolder, "haip/issuance/issuance.json"),
    );
    await request(app.getHttpServer())
        .post("/issuer/config")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send({
            ...issuanceConfig,
            authorizationServers: issuanceConfig.authorizationServers?.map(
                (server) => ({
                    ...server,
                    walletAttestationRequired: false,
                }),
            ),
            dPopRequired: false,
            credentialResponseEncryption: false,
            credentialRequestEncryption: false,
            walletAttestationRequired: false,
            walletProviderTrustLists: [],
        } as IssuanceDto)
        .expect(201);

    // Import the pid credential configuration

    await request(app.getHttpServer())
        .post("/issuer/credentials")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig<CredentialConfigCreate>(
                join(configFolder, "haip/issuance/credentials/pid-no-key.json"),
            ),
        )
        .expect(201);

    // Import citizen presentation config
    await request(app.getHttpServer())
        .post("/verifier/config")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig<PresentationConfigCreateDto>(
                join(configFolder, "haip/presentation/pid.json"),
            ),
        )
        .expect(201);

    // Import the citizen attribute provider
    await request(app.getHttpServer())
        .post("/issuer/attribute-providers")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig(
                join(configFolder, "haip/attribute-providers/citizen-ap.json"),
            ),
        )
        .expect(201);

    // Import the citizen credential configuration
    await request(app.getHttpServer())
        .post("/issuer/credentials")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig<CredentialConfigCreate>(
                join(configFolder, "haip/issuance/credentials/citizen.json"),
            ),
        )
        .expect(201);

    // Import mDOC credential configuration
    await request(app.getHttpServer())
        .post("/issuer/credentials")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig<CredentialConfigCreate>(
                join(configFolder, "haip/issuance/credentials/pid-mdoc.json"),
            ),
        )
        .expect(201);

    await request(app.getHttpServer())
        .post("/issuer/credentials")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(
            readConfig<CredentialConfigCreate>(
                join(
                    configFolder,
                    "haip/issuance/credentials/pid-mdoc-no-key.json",
                ),
            ),
        )
        .expect(201);

    return { app, authToken, clientId, clientSecret };
}

/**
 * Adds a copy of the `pid-no-key` configuration with its ID as its own
 * `scope`; the fixtures with a scope all share `pid`.
 */
export async function createScopedConfiguration(
    app: INestApplication<App>,
    authToken: string,
    id: string,
): Promise<void> {
    const base = readConfig<CredentialConfigCreate>(
        resolve(
            __dirname,
            "fixtures/haip/issuance/credentials/pid-no-key.json",
        ),
    );
    await request(app.getHttpServer())
        .post("/issuer/credentials")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send({ ...base, id, config: { ...base.config, scope: id } })
        .expect(201);
}

/**
 * `trusted_authorities` of a DCQL credential query that accepts the test
 * issuer (attestation key chain), listed in the fixture trust list
 * `haip/trust-lists/pid-tl.json`.
 */
export const FIXTURE_TRUSTED_AUTHORITIES = [
    {
        type: "etsi_tl" as const,
        values: [{ trustListId: "580831bc-ef11-43f4-a3be-a2b6bf1b29a3" }],
    },
];

/**
 * Shared test context returned by setupPresentationTestApp
 */
export interface PresentationTestContext {
    app: INestApplication<App>;
    authToken: string;
    host: string;
    clientId: string;
    clientSecret: string;
    privateIssuerKey: CryptoKey;
    issuerCert: string;
    /** Full certificate chain as base64 DER values (ready for x5c header) */
    issuerCertChain: string[];
    statusListService: StatusListService;
}

/**
 * Sets up a complete test application for presentation e2e tests.
 * This includes keys, certificates, presentation configs, and trust lists.
 */
export async function setupPresentationTestApp(): Promise<PresentationTestContext> {
    // Delete the database
    rmSync("../../tmp/service.db", { force: true });

    const moduleFixture: TestingModule = await Test.createTestingModule({
        imports: [AppModule],
    }).compile();

    const app = moduleFixture.createNestApplication();
    app.useSecurityHeaders(securityHeadersOptions(false));
    app.useGlobalPipes(createAppValidationPipe());

    const configService = app.get(ConfigService);
    const configFolder = resolve(__dirname + "/fixtures");
    configService.set("CONFIG_FOLDER", configFolder);
    const host = configService.getOrThrow("PUBLIC_URL");
    const clientId = configService.getOrThrow<string>("AUTH_CLIENT_ID");
    const clientSecret = configService.getOrThrow<string>("AUTH_CLIENT_SECRET");

    const statusListService = app.get(StatusListService);

    await app.init();
    await app.listen(3000);

    const authToken = await getToken(app, clientId, clientSecret);

    // Helper to make requests and show detailed error on failure
    async function expectRequest(
        req: request.Test,
        expectedStatus: number,
    ): Promise<request.Response> {
        const res = await req;
        if (res.status !== expectedStatus) {
            console.error(
                `Request failed: expected ${expectedStatus}, got ${res.status} for endpoint ${req.url}`,
            );
            console.error("Response body:", JSON.stringify(res.body, null, 2));
        }
        expect(res.status).toBe(expectedStatus);
        return res;
    }

    // Import access key chain (for OAuth/authentication)
    const accessKeyChain = readConfig<KeyChainImportDto>(
        join(configFolder, "haip/key-chains/access.json"),
    );

    await expectRequest(
        request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(accessKeyChain),
        201,
    );

    // Import presentation configuration without webhook
    await expectRequest(
        request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<PresentationConfigCreateDto>(
                    join(configFolder, "haip/presentation/pid-no-hook.json"),
                ),
            ),
        201,
    );

    // Import status list key chain
    const statusListKeyChain = readConfig<KeyChainImportDto>(
        join(configFolder, "haip/key-chains/status-list.json"),
    );

    await expectRequest(
        request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(statusListKeyChain),
        201,
    );

    // Import trust list key chain
    const trustListKeyChain = readConfig<KeyChainImportDto>(
        join(configFolder, "haip/key-chains/trust-list.json"),
    );

    await expectRequest(
        request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(trustListKeyChain),
        201,
    );

    // Import attestation key chain (referenced by trust list entities for credential signing)
    const attestationKeyChain = readConfig<KeyChainImportDto>(
        join(configFolder, "haip/key-chains/attestation.json"),
    );

    await expectRequest(
        request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send(attestationKeyChain),
        201,
    );

    // Retrieve the active (leaf) key and certificate from the imported attestation key chain.
    // With rotation enabled, the fixture key becomes the root CA and a new leaf key is generated.
    const keyChainService = app.get(KeyChainService);
    const attestationEntity = await keyChainService.getEntity(
        "root",
        attestationKeyChain.id!,
    );
    const privateIssuerKey = (await importJWK(
        attestationEntity.activeJwk,
        "ES256",
        { extractable: true },
    )) as CryptoKey;

    // Split the certificate chain into individual PEMs
    const certPems = attestationEntity.activeCertificate.match(
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    ) ?? [attestationEntity.activeCertificate];
    const issuerCert = certPems[0]; // leaf PEM (for mdoc)
    const issuerCertChain = certPems.map((pem) =>
        pem
            .replace("-----BEGIN CERTIFICATE-----", "")
            .replace("-----END CERTIFICATE-----", "")
            .replaceAll(/\r?\n|\r/g, ""),
    );

    // Import trust list
    await expectRequest(
        request(app.getHttpServer())
            .post("/trust-list")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<TrustListCreateDto>(
                    join(configFolder, "haip/trust-lists/pid-tl.json"),
                ),
            ),
        201,
    );

    // import webhook endpoint for testing webhook calls
    await expectRequest(
        request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<CreateWebhookEndpointDto>(
                    join(
                        configFolder,
                        "haip/webhook-endpoints/notification.json",
                    ),
                ),
            ),
        201,
    );

    // Import presentation configs for pid-de and pid
    await expectRequest(
        request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<PresentationConfigCreateDto>(
                    join(configFolder, "haip/presentation/pid-de.json"),
                ),
            ),
        201,
    );

    await expectRequest(
        request(app.getHttpServer())
            .post("/verifier/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send(
                readConfig<PresentationConfigCreateDto>(
                    join(configFolder, "haip/presentation/pid.json"),
                ),
            ),
        201,
    );

    return {
        app,
        authToken,
        host,
        clientId,
        clientSecret,
        privateIssuerKey,
        issuerCert,
        issuerCertChain,
        statusListService,
    };
}

/**
 * Encrypts an OID4VP response. `vp_token` is one presentation for
 * `credentialId`, or the whole `vp_token` object (then `credentialId` is
 * ignored).
 */
export async function encryptVpToken(
    vp_token: string | Record<string, string[]>,
    credentialId: string,
    resolved: ResolvedOpenid4vpAuthorizationRequest,
    enc: "A128GCM" | "A256GCM" = "A128GCM",
): Promise<string> {
    const key = (await importJWK(
        resolved.authorizationRequestPayload.client_metadata?.jwks
            ?.keys[0] as JWK,
        "ECDH-ES",
    )) as CryptoKey;

    return new EncryptJWT({
        vp_token:
            typeof vp_token === "string"
                ? { [credentialId]: [vp_token] }
                : vp_token,
        state: resolved.authorizationRequestPayload.state!,
    })
        .setProtectedHeader({
            alg: "ECDH-ES",
            enc,
        })
        .setIssuedAt()
        .setExpirationTime("2h")
        .encrypt(key);
}

/**
 * Creates a test fetch function for Openid4vpClient that routes requests through supertest
 */
export function createTestFetch(
    app: INestApplication<App>,
    getHost: () => string,
) {
    return async (uri: string, init: RequestInit) => {
        const path = uri.split(getHost())[1];
        let response: request.Response;
        if (init.method?.toUpperCase() === "POST") {
            response = await request(app.getHttpServer())
                .post(path)
                .trustLocalhost()
                .send(init.body!);
        } else {
            response = await request(app.getHttpServer())
                .get(path)
                .trustLocalhost();
        }
        // The libraries read the body within their size limits, so this is
        // a real Response.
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
}

/**
 * The `issuer_state` of a credential offer URI: the offer's wallet reference,
 * the last path segment of its `credential_offer_uri` (never the session ID).
 */
export function issuerStateOf(uri: string): string {
    const offerUri =
        new URL(uri).searchParams.get("credential_offer_uri") ?? "";
    const match = /\/credential-offers\/([^/?#]+)$/.exec(offerUri);
    if (!match) throw new Error(`No credential offer reference in ${uri}`);
    return match[1];
}

/** The wallet nonce in the `request_uri` of an OID4VP request URI. */
export function walletNonceOf(uri: string): string {
    const requestUri = new URL(uri).searchParams.get("request_uri") ?? "";
    const match = /\/presentations\/([^/]+)\/oid4vp\//.exec(requestUri);
    if (!match) throw new Error(`No wallet nonce in ${uri}`);
    return match[1];
}

/**
 * Helper function to create a presentation request via the verifier API
 */
export function createPresentationRequest(
    app: INestApplication<App>,
    authToken: string,
    requestBody: PresentationRequest,
) {
    return request(app.getHttpServer())
        .post("/verifier/offer")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(requestBody);
}
