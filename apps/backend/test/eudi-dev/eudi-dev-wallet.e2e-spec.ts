import {
    cpSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import https from "node:https";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Test, TestingModule } from "@nestjs/testing";
import axios, { type AxiosInstance } from "axios";
import { decodeProtectedHeader } from "jose";
import { Logger } from "nestjs-pino";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { getDefaultSecret, readConfig } from "../utils.js";
import {
    EUDI_DEV_IMAGE,
    EUDI_DEV_URL,
    startEudiDevWallet,
} from "./eudi-dev-setup.js";

/**
 * Interoperability of EUDIPLO with the independent eudi-dev test wallet.
 *
 * EUDIPLO issues an SD-JWT VC and an mdoc PID into eudi-dev and asks for them
 * back. The wallet runs in debug mode with its HAIP and ARF checks, so a flow
 * goes on after a finding. A test passes when EUDIPLO completes the session;
 * the wallet's findings are collected in tmp/eudi-dev-logs/findings.json for
 * triage, not asserted, until we know which of them are ours.
 *
 * EUDIPLO trusts eudi-dev's wallet attestations through the wallet's own
 * ETSI TS 119 602 wallet provider list, fetched by URL and pinned to its
 * signing certificate.
 */

const TEST_DB_PATH = resolve(__dirname, "../../../../tmp/service.db");
const REPORT_DIR = resolve(__dirname, "../../../../tmp/eudi-dev-logs");
const FIXTURES = resolve(__dirname, "../fixtures");
// A copy of the fixtures with eudi-dev's wallet provider list, see
// prepareConfigFolder().
const CONFIG_FOLDER = resolve(__dirname, "../../../../tmp/eudi-dev-config");

const SD_JWT_REQUEST_ID = "pid-no-hook";
const MDOC_REQUEST_ID = "eudi-dev-pid-mdoc";
const MDOC_TRUST_LIST_ID = "eudi-dev-mdoc-issuers";
// Key chains of the haip fixture tenant.
const keyChainId = (name: string) =>
    readConfig<{ id: string }>(join(FIXTURES, `haip/key-chains/${name}.json`))
        .id;
const MDOC_ATTESTATION_KEY_CHAIN_ID = keyChainId("attestation-mdoc");
const STATUS_LIST_KEY_CHAIN_ID = keyChainId("status-list");
const TRUST_LIST_KEY_CHAIN_ID = keyChainId("trust-list");

type Finding = { flow: string; findings: unknown };

describe("eudi-dev wallet interoperability", () => {
    let app: INestApplication;
    let wallet: StartedTestContainer;
    let backend: AxiosInstance;
    const walletApi = axios.create({
        baseURL: EUDI_DEV_URL,
        // Keep the wallet's error bodies for the report instead of throwing.
        validateStatus: () => true,
    });
    const report: Finding[] = [];

    function record(flow: string, body: { findings?: unknown }) {
        report.push({ flow, findings: body?.findings ?? [] });
        if (Array.isArray(body?.findings) && body.findings.length > 0) {
            console.log(
                `eudi-dev findings for ${flow}:\n- ${body.findings.join("\n- ")}`,
            );
        }
    }

    async function waitForSession(id: string): Promise<string> {
        let status = "";
        for (let attempt = 0; attempt < 20; attempt++) {
            const { data } = await backend.get<{ status: string }>(
                `/session/${id}`,
            );
            status = data.status;
            if (status !== "active" && status !== "fetched") {
                return status;
            }
            await new Promise((r) => setTimeout(r, 250));
        }
        return status;
    }

    async function issue(credentialConfigurationId: string) {
        const offer = await backend.post<{ uri: string; session: string }>(
            "/issuer/offer",
            {
                response_type: "uri",
                credentialConfigurationIds: [credentialConfigurationId],
                flow: "pre_authorized_code",
            },
        );
        const response = await walletApi.post("/api/offers", {
            uri: offer.data.uri,
        });
        record(`issuance ${credentialConfigurationId}`, response.data);
        return { response, session: offer.data.session };
    }

    async function present(requestId: string) {
        const request = await backend.post<{ uri: string; session: string }>(
            "/verifier/offer",
            { response_type: "uri", requestId },
        );
        const response = await walletApi.post("/api/presentations", {
            uri: request.data.uri,
        });
        record(`presentation ${requestId}`, response.data);
        return { response, session: request.data.session };
    }

    /**
     * Copy the fixtures and make the issuance configuration trust eudi-dev's
     * wallet and key attestations through the wallet's own list. The folder
     * provisions the issuance configuration, and the API refuses changes to
     * file-managed resources, so the list goes into the file.
     */
    async function prepareConfigFolder() {
        const listUrl = `${EUDI_DEV_URL}/api/trustlists/wallet-provider`;
        const { data: listJwt } = await axios.get<string>(listUrl, {
            responseType: "text",
        });
        const { x5c } = decodeProtectedHeader(listJwt.trim());
        if (!x5c?.[0]) {
            throw new Error("eudi-dev wallet provider list has no x5c header");
        }
        rmSync(CONFIG_FOLDER, { recursive: true, force: true });
        cpSync(FIXTURES, CONFIG_FOLDER, { recursive: true });
        updateConfigFile("haip/issuance/issuance.json", (spec) => {
            spec.walletProviderTrustLists = [
                { url: listUrl, verifierX509Der: x5c[0] },
            ];
        });
        // The pid credential is issued as the domestic urn:eudi:pid:de:1, which
        // the request does not list (OID4VP 1.0 Appendix B.3.5).
        updateConfigFile(
            `haip/presentation/${SD_JWT_REQUEST_ID}.json`,
            (spec) => {
                spec.dcql_query.credentials[0].meta.vct_values.push(
                    readConfig<{ vct: string }>(
                        join(FIXTURES, "haip/issuance/credentials/pid.json"),
                    ).vct,
                );
            },
        );
    }

    /** Change the spec of a file in the fixture copy. */
    function updateConfigFile(path: string, change: (spec: any) => void) {
        const file = join(CONFIG_FOLDER, path);
        const document = JSON.parse(readFileSync(file, "utf8"));
        change(document.spec);
        writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
    }

    /**
     * The haip fixture asks for mdoc PIDs from the OIDF issuers only, so add a
     * list with EUDIPLO's own mdoc issuer and a request that uses it.
     */
    async function createMdocRequest() {
        await backend.post("/trust-list", {
            id: MDOC_TRUST_LIST_ID,
            description: "EUDIPLO mdoc PID issuer for the eudi-dev tests",
            profile: "eaa-providers",
            keyChainId: TRUST_LIST_KEY_CHAIN_ID,
            scheme: {
                name: "EUDIPLO test mdoc issuers",
                operatorAddress: {
                    streetAddress: "Example Street 1",
                    locality: "Berlin",
                    postalCode: "10115",
                    country: "DE",
                    contactUri: "info@example.com",
                    website: "https://example.com/",
                },
                informationUri: "https://example.com/scheme",
                legalNotice: "Test list; not operated under any scheme.",
            },
            entities: [
                {
                    type: "internal",
                    issuerKeyChainId: MDOC_ATTESTATION_KEY_CHAIN_ID,
                    revocationKeyChainId: STATUS_LIST_KEY_CHAIN_ID,
                    info: {
                        name: "mdoc PID Provider",
                        locale: "en",
                        contactUri: "info@example.com",
                        website: "https://example.com/",
                        country: "DE",
                        uri: "https://example.com/terms",
                        phone: "+49-30-1234567",
                    },
                },
            ],
        });
        await backend.post("/verifier/config", {
            id: MDOC_REQUEST_ID,
            description: "mdoc PID for the eudi-dev tests",
            dcql_query: {
                credentials: [
                    {
                        id: "pid-mdoc",
                        format: "mso_mdoc",
                        meta: { doctype_value: "eu.europa.ec.eudi.pid.1" },
                        claims: [
                            {
                                path: ["eu.europa.ec.eudi.pid.1", "given_name"],
                                intent_to_retain: false,
                            },
                        ],
                        trusted_authorities: [
                            {
                                type: "etsi_tl",
                                values: [{ trustListId: MDOC_TRUST_LIST_ID }],
                            },
                        ],
                    },
                ],
            },
        });
    }

    beforeAll(async () => {
        rmSync(TEST_DB_PATH, { force: true });
        wallet = await startEudiDevWallet();
        const { data: version } = await walletApi.get("/api/version");
        console.log(`eudi-dev ${version.version} (${EUDI_DEV_IMAGE})`);
        await prepareConfigFolder();

        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = moduleFixture.createNestApplication<NestExpressApplication>({
            httpsOptions: {
                key: readFileSync(resolve(__dirname, "../key.pem")),
                cert: readFileSync(resolve(__dirname, "../cert.pem")),
            },
        });
        app.useLogger(app.get(Logger));
        app.useGlobalPipes(createAppValidationPipe());
        const configService = app.get(ConfigService);
        configService.set("FOLDER", resolve(__dirname, "../../../../tmp"));
        configService.set("CONFIG_FOLDER", CONFIG_FOLDER);
        configService.set("CONFIG_IMPORT_MODE", "create");
        await app.init();
        await app.listen(3000, "0.0.0.0");

        const unauthenticated = axios.create({
            baseURL: "https://localhost:3000",
            httpsAgent: new https.Agent({
                ca: readFileSync(resolve(__dirname, "../cert.pem")),
                checkServerIdentity: () => undefined,
            }),
        });
        const client = readConfig<{ clientId: string; secret: string }>(
            join(CONFIG_FOLDER, "haip/clients/test.json"),
        );
        const { data: token } = await unauthenticated.post<{
            access_token: string;
        }>("/api/oauth2/token", {
            client_id: client.clientId,
            client_secret: getDefaultSecret(client.secret),
            grant_type: "client_credentials",
        });
        backend = axios.create({
            baseURL: "https://localhost:3000",
            httpsAgent: unauthenticated.defaults.httpsAgent,
            headers: { Authorization: `Bearer ${token.access_token}` },
        });
        // Name the request and EUDIPLO's reason when a setup call fails.
        backend.interceptors.response.use(undefined, (error) => {
            const { config, response } = error ?? {};
            throw new Error(
                `${config?.method?.toUpperCase()} ${config?.url} answered ${response?.status}: ${JSON.stringify(response?.data)}`,
                { cause: error },
            );
        });

        await createMdocRequest();
    }, 300_000);

    afterAll(async () => {
        mkdirSync(REPORT_DIR, { recursive: true });
        writeFileSync(
            join(REPORT_DIR, "findings.json"),
            `${JSON.stringify({ image: EUDI_DEV_IMAGE, flows: report }, null, 2)}\n`,
        );
        if (wallet) {
            const logs = await wallet.logs();
            const chunks: Buffer[] = [];
            await new Promise<void>((done) => {
                logs.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
                logs.on("end", done);
                setTimeout(done, 2_000);
            });
            writeFileSync(
                join(REPORT_DIR, "wallet.log"),
                Buffer.concat(chunks),
            );
        }
        await app?.close();
        await wallet?.stop();
    });

    test("issues an SD-JWT VC PID", async () => {
        const { response, session } = await issue("pid");
        expect(response.status, JSON.stringify(response.data)).toBe(200);
        expect(response.data.credential_id).toBeDefined();
        expect(await waitForSession(session)).toBe("completed");
    });

    test("issues an mdoc PID", async () => {
        const { response, session } = await issue("pid-mdoc");
        expect(response.status, JSON.stringify(response.data)).toBe(200);
        expect(response.data.credential_id).toBeDefined();
        expect(await waitForSession(session)).toBe("completed");
    });

    test("verifies the SD-JWT VC PID", async () => {
        const { response, session } = await present(SD_JWT_REQUEST_ID);
        expect(response.status, JSON.stringify(response.data)).toBe(200);
        expect(response.data.status, JSON.stringify(response.data)).toBe(
            "submitted",
        );
        expect(await waitForSession(session)).toBe("completed");
    });

    test("verifies the mdoc PID", async () => {
        const { response, session } = await present(MDOC_REQUEST_ID);
        expect(response.status, JSON.stringify(response.data)).toBe(200);
        expect(response.data.status, JSON.stringify(response.data)).toBe(
            "submitted",
        );
        expect(await waitForSession(session)).toBe("completed");
    });
});
