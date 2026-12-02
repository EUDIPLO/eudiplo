import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import {
    createServer,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { p256, p384, p521 } from "@noble/curves/nist.js";

/**
 * A mock CSC v2 service (Cloud Signature Consortium) for E2E suites: OAuth2
 * client credentials, credentials/list, credentials/info,
 * credentials/authorize and signatures/signHash, holding one credential.
 */

const CSC_CREDENTIAL_ID = "[INTESIQCSEALEC]_SEAL_351_SIGN_1781018892758";
const CSC_USER_ID = "eudiplo_user";
const CSC_PIN = "1123581321";
const CSC_ACCESS_TOKEN = "mock-csc-access-token";
const CSC_SAD = "mock-csc-sad-token";

/**
 * Error description the mock returns for a failed signHash call. A wallet
 * must never receive it.
 */
export const CSC_SIGN_FAILURE_DESCRIPTION = "HSM slot 3 is not reachable";

function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
}

export function base64UrlOrBase64ToBuffer(value: string): Buffer {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    return Buffer.from(padded, "base64");
}

type RouteHandler = (
    req: IncomingMessage,
    res: ServerResponse,
) => Promise<boolean>;

/** An authorize or signHash request the mock received. */
export interface SignHashRequest {
    endpoint: "authorize" | "signHash";
    hashes: string[];
    hashAlgorithmOID?: string;
    signAlgo?: string;
    /** For signHash: whether the mock refused it (see `failSignHash`). */
    failed?: boolean;
}

/** Fails signHash calls on demand. */
export interface SignHashFailures {
    /**
     * The next signHash call fails, after `after` calls that succeed. The
     * failure answers HTTP 500 with {@link CSC_SIGN_FAILURE_DESCRIPTION}.
     */
    failSignHash(options?: { after?: number }): void;
}

/** Signs a hash as it is, without hashing it again (like a remote QSCD). */
function signDigest(privateKey: KeyObject, digest: Uint8Array): Uint8Array {
    const { crv, d } = privateKey.export({ format: "jwk" });
    const curve = { "P-256": p256, "P-384": p384, "P-521": p521 }[crv!]!;
    return curve.sign(digest, Buffer.from(d!, "base64url"), {
        prehash: false,
        format: "der",
    });
}

function buildCscRouteHandlers(input: {
    privateKey: KeyObject;
    certificatePem: string;
    signRequests: SignHashRequest[];
    /** Whether the signHash call about to be answered fails. */
    nextSignHashFails: () => boolean;
}): RouteHandler[] {
    const { privateKey, certificatePem, signRequests } = input;

    const tokenHandler: RouteHandler = async (req, res) => {
        if (req.method !== "POST" || req.url !== "/oauth2/token") {
            return false;
        }

        const body = new URLSearchParams(await readBody(req));
        if (
            body.get("grant_type") !== "client_credentials" ||
            body.get("client_id") !== "eudiplo-test" ||
            body.get("client_secret") !== "test-secret"
        ) {
            sendJson(res, 401, { error: "invalid_client" });
            return true;
        }

        sendJson(res, 200, {
            access_token: CSC_ACCESS_TOKEN,
            token_type: "Bearer",
            expires_in: 3600,
        });
        return true;
    };

    const listHandler: RouteHandler = async (req, res) => {
        if (req.method !== "POST" || req.url !== "/csc/v2/credentials/list") {
            return false;
        }

        const payload = JSON.parse(await readBody(req)) as { userID?: string };
        if (payload.userID !== CSC_USER_ID) {
            sendJson(res, 400, { error: "invalid_user" });
            return true;
        }

        sendJson(res, 200, { credentialIDs: [CSC_CREDENTIAL_ID] });
        return true;
    };

    const infoHandler: RouteHandler = async (req, res) => {
        if (req.method !== "POST" || req.url !== "/csc/v2/credentials/info") {
            return false;
        }

        const payload = JSON.parse(await readBody(req)) as {
            credentialID?: string;
        };
        if (payload.credentialID !== CSC_CREDENTIAL_ID) {
            sendJson(res, 404, { error: "credential_not_found" });
            return true;
        }

        const certB64 = certificatePem
            .replace("-----BEGIN CERTIFICATE-----", "")
            .replace("-----END CERTIFICATE-----", "")
            .replace(/\s+/g, "");
        sendJson(res, 200, {
            cert: {
                certificates: [certB64],
            },
        });
        return true;
    };

    const authorizeHandler: RouteHandler = async (req, res) => {
        if (
            req.method !== "POST" ||
            req.url !== "/csc/v2/credentials/authorize"
        ) {
            return false;
        }

        const payload = JSON.parse(await readBody(req)) as {
            credentialID?: string;
            authData?: Array<{ id?: string; value?: string }>;
            hashes?: string[];
            hashAlgorithmOID?: string;
        };
        signRequests.push({
            endpoint: "authorize",
            hashes: payload.hashes ?? [],
            hashAlgorithmOID: payload.hashAlgorithmOID,
        });
        const pin = payload.authData?.find((a) => a.id === "PIN")?.value;
        if (payload.credentialID !== CSC_CREDENTIAL_ID || pin !== CSC_PIN) {
            sendJson(res, 401, { error: "invalid_auth_data" });
            return true;
        }

        sendJson(res, 200, { SAD: CSC_SAD });
        return true;
    };

    const signHandler: RouteHandler = async (req, res) => {
        if (
            req.method !== "POST" ||
            req.url !== "/csc/v2/signatures/signHash"
        ) {
            return false;
        }

        const payload = JSON.parse(await readBody(req)) as {
            credentialID?: string;
            SAD?: string;
            hashes?: string[];
            hashAlgorithmOID?: string;
            signAlgo?: string;
        };
        if (
            payload.credentialID !== CSC_CREDENTIAL_ID ||
            payload.SAD !== CSC_SAD ||
            !payload.hashes?.[0]
        ) {
            sendJson(res, 400, { error: "invalid_sign_request" });
            return true;
        }

        const failed = input.nextSignHashFails();
        signRequests.push({
            endpoint: "signHash",
            hashes: payload.hashes,
            hashAlgorithmOID: payload.hashAlgorithmOID,
            signAlgo: payload.signAlgo,
            failed,
        });
        if (failed) {
            sendJson(res, 500, {
                error: "server_error",
                error_description: CSC_SIGN_FAILURE_DESCRIPTION,
            });
            return true;
        }
        const digest = base64UrlOrBase64ToBuffer(payload.hashes[0]);
        const derSignature = signDigest(privateKey, digest);

        sendJson(res, 200, {
            signatures: [Buffer.from(derSignature).toString("base64")],
        });
        return true;
    };

    return [
        tokenHandler,
        listHandler,
        infoHandler,
        authorizeHandler,
        signHandler,
    ];
}

async function dispatchCscRequest(
    req: IncomingMessage,
    res: ServerResponse,
    handlers: RouteHandler[],
): Promise<void> {
    if (
        req.url !== "/oauth2/token" &&
        req.headers.authorization !== `Bearer ${CSC_ACCESS_TOKEN}`
    ) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
    }

    for (const handler of handlers) {
        if (await handler(req, res)) {
            return;
        }
    }

    sendJson(res, 404, { error: "not_found" });
}

/**
 * Starts a mock CSC service holding one credential: the P-256 test key
 * (`test/key.pem`, `test/cert.pem`) unless another one is given.
 */
export function startCscServer(
    credential: { privateKeyPem: string; certificatePem: string } = {
        privateKeyPem: readFileSync(join(__dirname, "../key.pem"), "utf8"),
        certificatePem: readFileSync(join(__dirname, "../cert.pem"), "utf8"),
    },
): Promise<
    {
        server: Server;
        baseUrl: string;
        signRequests: SignHashRequest[];
    } & SignHashFailures
> {
    const privateKey = createPrivateKey(credential.privateKeyPem);
    const signRequests: SignHashRequest[] = [];
    let pendingFailure: { after: number } | undefined;
    const nextSignHashFails = () => {
        if (!pendingFailure) return false;
        if (pendingFailure.after > 0) {
            pendingFailure.after -= 1;
            return false;
        }
        pendingFailure = undefined;
        return true;
    };
    const handlers = buildCscRouteHandlers({
        privateKey,
        certificatePem: credential.certificatePem,
        signRequests,
        nextSignHashFails,
    });

    const server = createServer(async (req, res) => {
        try {
            await dispatchCscRequest(req, res, handlers);
        } catch (err) {
            console.error("CSC stub request failed", err);
            sendJson(res, 500, { error: "server_error" });
        }
    });

    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${port}`,
                signRequests,
                failSignHash: ({ after = 0 } = {}) => {
                    pendingFailure = { after };
                },
            });
        });
    });
}

/** kms.json entry of a CSC provider backed by a mock server. */
export function cscProvider(id: string, baseUrl: string, extra: object = {}) {
    return {
        id,
        type: "csc",
        baseUrl,
        tokenUrl: `${baseUrl}/oauth2/token`,
        clientId: "eudiplo-test",
        clientSecret: "test-secret",
        scope: "service",
        userId: CSC_USER_ID,
        useAuthorizeEndpoint: true,
        authorizeAuthData: [
            {
                id: "PIN",
                value: CSC_PIN,
            },
        ],
        ...extra,
    };
}

/** Stops the given mock servers. */
export function stopServers(servers: Server[]): Promise<void[]> {
    return Promise.all(
        servers.map(
            (server) =>
                new Promise<void>((resolve) => server.close(() => resolve())),
        ),
    );
}
