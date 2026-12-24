import {
    BadRequestException,
    Controller,
    Get,
    INestApplication,
    Post,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { App } from "supertest/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";
import {
    configureBodyParsers,
    configureCors,
    configureDocsHeaders,
    docsConnectUrls,
    GLOBAL_PREFIX_EXCLUSIONS,
    isManagementApiPath,
    ROUTE_CONFLICT_POLICY,
    securityHeadersOptions,
    startupMessage,
    withConnectSources,
} from "./main.helpers.js";
import { oid4vciBodyParseErrorHandler } from "./oid4vci-body-parse-error.middleware.js";

@Controller("tenants")
class ManagementController {
    @Get()
    list() {
        return [];
    }
}

@Controller("presentations/:sessionId/oid4vp")
class ProtocolController {
    @Post()
    respond() {
        return {};
    }
}

@Controller("issuers/:tenantId/key-chains/:keyChainId/certificates")
class CertificateChainController {
    @Get(":thumbprint")
    pem() {
        return "pem";
    }

    @Get(":thumbprint/cose")
    cose() {
        return "cose";
    }
}

@Controller("issuers/:tenantId/key-chains/:keyChainId/crl")
class CrlController {
    @Get()
    crl() {
        return "crl";
    }
}

const ALLOWED = "https://console.example.com";
const OTHER = "https://evil.example.com";

async function createApp(allowedOrigins: string[]) {
    const moduleRef = await Test.createTestingModule({
        controllers: [
            ManagementController,
            ProtocolController,
            CertificateChainController,
            CrlController,
        ],
    }).compile();
    const app = moduleRef.createNestApplication<INestApplication<App>>({
        logger: false,
    });
    configureCors(app, allowedOrigins);
    app.setGlobalPrefix("api", { exclude: GLOBAL_PREFIX_EXCLUSIONS });
    await app.init();
    return app;
}

function preflight(app: INestApplication<App>, path: string, origin: string) {
    return request(app.getHttpServer())
        .options(path)
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "authorization,content-type");
}

describe("isManagementApiPath", () => {
    it.each(["/api", "/api/", "/api/tenants", "/API/tenants"])(
        "treats %s as management API",
        (path) => {
            expect(isManagementApiPath(path)).toBe(true);
        },
    );

    it.each([
        "/",
        "/health",
        "/apis",
        "/apidocs",
        "/presentations/abc/oid4vp",
        "/.well-known/openid-credential-issuer",
    ])("treats %s as not management API", (path) => {
        expect(isManagementApiPath(path)).toBe(false);
    });
});

describe("GLOBAL_PREFIX_EXCLUSIONS", () => {
    it("serves the x5u certificate chains without the /api prefix, as credentials name them", async () => {
        const app = await createApp([]);
        try {
            const base = "/issuers/t/key-chains/k/certificates/x";
            await request(app.getHttpServer())
                .get(base)
                .expect(200)
                .expect("pem");
            await request(app.getHttpServer())
                .get(`${base}/cose`)
                .expect(200)
                .expect("cose");
            await request(app.getHttpServer()).get(`/api${base}`).expect(404);
        } finally {
            await app.close();
        }
    });

    it("serves the CRL at the distribution point certificates name, without the /api prefix", async () => {
        const app = await createApp([]);
        try {
            const url = "/issuers/t/key-chains/k/crl";
            await request(app.getHttpServer())
                .get(url)
                .expect(200)
                .expect("crl");
            await request(app.getHttpServer()).get(`/api${url}`).expect(404);
        } finally {
            await app.close();
        }
    });
});

describe("configureCors", () => {
    let app: INestApplication<App> | undefined;

    afterEach(async () => {
        await app?.close();
        app = undefined;
    });

    it("allows every origin everywhere when no origins are configured", async () => {
        app = await createApp([]);

        const res = await preflight(app, "/api/tenants", OTHER);
        expect(res.status).toBe(204);
        expect(res.headers["access-control-allow-origin"]).toBe("*");

        const get = await request(app.getHttpServer())
            .get("/api/tenants")
            .set("Origin", OTHER);
        expect(get.headers["access-control-allow-origin"]).toBe("*");
    });

    it("allows a configured origin on the management API", async () => {
        app = await createApp([ALLOWED, "http://localhost:4200"]);

        const res = await preflight(app, "/api/tenants", ALLOWED);
        expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED);
        expect(res.headers.vary).toContain("Origin");

        const get = await request(app.getHttpServer())
            .get("/api/tenants")
            .set("Origin", ALLOWED);
        expect(get.status).toBe(200);
        expect(get.headers["access-control-allow-origin"]).toBe(ALLOWED);
    });

    it("withholds CORS headers from other origins on the management API", async () => {
        app = await createApp([ALLOWED]);

        for (const path of ["/api/tenants", "/API/tenants"]) {
            const res = await preflight(app, path, OTHER);
            expect(res.headers["access-control-allow-origin"]).toBeUndefined();
        }

        const get = await request(app.getHttpServer())
            .get("/api/tenants")
            .set("Origin", OTHER);
        expect(get.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("keeps protocol endpoints open to all origins", async () => {
        app = await createApp([ALLOWED]);

        const res = await preflight(app, "/presentations/abc/oid4vp", OTHER);
        expect(res.status).toBe(204);
        expect(res.headers["access-control-allow-origin"]).toBe("*");

        const post = await request(app.getHttpServer())
            .post("/presentations/abc/oid4vp")
            .set("Origin", OTHER);
        expect(post.status).toBe(201);
        expect(post.headers["access-control-allow-origin"]).toBe("*");
    });
});

describe("configureBodyParsers", () => {
    it("reads both encrypted request media types as text before JSON, with a 10 MB limit, then maps OID4VCI parse failures", () => {
        // One log, so that the order of parsers and error handler is checked.
        const calls: unknown[][] = [];
        configureBodyParsers({
            useBodyParser: (...args: unknown[]) =>
                calls.push(["useBodyParser", ...args]),
            use: (...args: unknown[]) => calls.push(["use", ...args]),
        } as never);
        expect(calls).toEqual([
            [
                "useBodyParser",
                "text",
                {
                    type: [
                        "application/jwt",
                        "application/openid4vci-credential-request+jwt",
                    ],
                    limit: "10mb",
                },
            ],
            ["useBodyParser", "json", { limit: "10mb" }],
            ["use", oid4vciBodyParseErrorHandler],
        ]);
    });
});

describe("ROUTE_CONFLICT_POLICY", () => {
    @Controller("dup")
    class FirstDuplicate {
        @Get()
        list() {
            return [];
        }
    }

    @Controller("dup")
    class SecondDuplicate {
        @Get()
        list() {
            return [];
        }
    }

    @Controller("session")
    class LiteralBeforeParameter {
        @Get("stats")
        stats() {
            return {};
        }

        @Get(":id")
        byId() {
            return {};
        }
    }

    async function start(...controllers: (new () => unknown)[]) {
        const moduleRef = await Test.createTestingModule({
            controllers,
        }).compile();
        const app = moduleRef.createNestApplication({
            logger: false,
            routeConflictPolicy: ROUTE_CONFLICT_POLICY,
        });
        try {
            await app.init();
        } finally {
            await app.close();
        }
    }

    it("stops the start when two routes have the same method and path", async () => {
        await expect(start(FirstDuplicate, SecondDuplicate)).rejects.toThrow(
            /Duplicate route: GET \/dup/,
        );
    });

    it("allows a literal route declared before a parameter route", async () => {
        await expect(start(LiteralBeforeParameter)).resolves.toBeUndefined();
    });
});

describe("securityHeadersOptions", () => {
    @Controller()
    class PageController {
        @Get("logo")
        logo() {
            return "logo";
        }

        @Get("api/docs")
        docs() {
            return "docs";
        }

        @Get("refused")
        refused() {
            throw new BadRequestException("refused");
        }
    }

    async function headersOf(
        tlsEnabled: boolean,
        path: string,
        docsConnectUrls: string[] = [],
    ) {
        const moduleRef = await Test.createTestingModule({
            controllers: [PageController],
        }).compile();
        const app = moduleRef.createNestApplication({ logger: false });
        app.useSecurityHeaders(securityHeadersOptions(tlsEnabled));
        app.useGlobalFilters(new AllExceptionsFilter());
        configureDocsHeaders(app, docsConnectUrls);
        await app.init();
        try {
            return (await request(app.getHttpServer()).get(path)).headers;
        } finally {
            await app.close();
        }
    }

    it("sends helmet's defaults without the headers that break EUDIPLO", async () => {
        const headers = await headersOf(false, "/logo");

        expect(headers["content-security-policy"]).toContain(
            "default-src 'self'",
        );
        expect(headers["content-security-policy"]).toContain(
            "frame-ancestors 'self'",
        );
        // Swagger UI over plain HTTP keeps its own requests on HTTP.
        expect(headers["content-security-policy"]).not.toContain(
            "upgrade-insecure-requests",
        );
        // The web client shows logos from /storage on another origin.
        expect(headers["cross-origin-resource-policy"]).toBe("cross-origin");
        // A relying party keeps window.opener for a popup sign-in.
        expect(headers["cross-origin-opener-policy"]).toBeUndefined();
        expect(headers["strict-transport-security"]).toBeUndefined();
        expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
        expect(headers["x-content-type-options"]).toBe("nosniff");
        expect(headers["referrer-policy"]).toBe("no-referrer");
        expect(headers["x-powered-by"]).toBeUndefined();
    });

    it.each([
        ["a 404", "/missing"],
        ["an error answered by the exception filter", "/refused"],
    ])("sends the headers on %s as well", async (_, path) => {
        const headers = await headersOf(false, path);

        expect(headers["content-security-policy"]).toContain("default-src");
        expect(headers["x-content-type-options"]).toBe("nosniff");
    });

    it("sends HSTS without subdomains only when the backend terminates TLS", async () => {
        const headers = await headersOf(true, "/logo");

        expect(headers["strict-transport-security"]).toBe("max-age=31536000");
    });

    it("lets the Swagger UI connect to the token endpoint and the OIDC provider", async () => {
        const urls = [
            "https://public.example.com",
            "https://idp.example.com/realms/eudiplo",
            "http://keycloak:8080/realms/eudiplo",
        ];

        const docs = await headersOf(false, "/api/docs", urls);
        const other = await headersOf(false, "/logo", urls);

        expect(docs["content-security-policy"]).toContain(
            "connect-src 'self' https://public.example.com https://idp.example.com http://keycloak:8080",
        );
        expect(docs["cache-control"]).toBe(
            "no-cache, no-store, must-revalidate",
        );
        expect(other["content-security-policy"]).not.toContain("connect-src");
    });

    it("leaves out a value that is not a URL, with a warning", async () => {
        const warn = vi.fn();
        const moduleRef = await Test.createTestingModule({
            controllers: [PageController],
        }).compile();
        const app = moduleRef.createNestApplication({ logger: false });
        app.useSecurityHeaders(securityHeadersOptions(false));
        configureDocsHeaders(
            app,
            ["eudiplo.example.com", "https://idp.example.com/realms/x"],
            { warn },
        );
        await app.init();
        try {
            const res = await request(app.getHttpServer()).get("/api/docs");
            expect(res.headers["content-security-policy"]).toContain(
                "connect-src 'self' https://idp.example.com",
            );
        } finally {
            await app.close();
        }
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("eudiplo.example.com"),
        );
    });
});

describe("withConnectSources", () => {
    it("adds a connect-src directive", () => {
        expect(
            withConnectSources("default-src 'self'", ["https://a.example"]),
        ).toBe("default-src 'self';connect-src 'self' https://a.example");
    });

    it("merges into an existing connect-src instead of adding a second one", () => {
        expect(
            withConnectSources(
                "default-src 'self';connect-src 'self' https://a.example",
                ["https://a.example", "https://b.example"],
            ),
        ).toBe(
            "default-src 'self';connect-src 'self' https://a.example https://b.example",
        );
    });

    it("keeps the policy without origins", () => {
        expect(withConnectSources("default-src 'self'", [])).toBe(
            "default-src 'self'",
        );
    });
});

describe("docsConnectUrls", () => {
    it("allows only the token endpoint under PUBLIC_URL with built-in auth", () => {
        expect(
            docsConnectUrls("https://eudiplo.example.com", { mode: "builtin" }),
        ).toEqual(["https://eudiplo.example.com"]);
    });

    it.each(["keycloak", "generic"] as const)(
        "adds the public and internal issuer with %s",
        (mode) => {
            expect(
                docsConnectUrls("https://eudiplo.example.com", {
                    mode,
                    issuer: "https://idp.example.com/realms/eudiplo",
                    internalIssuer: "http://keycloak:8080/realms/eudiplo",
                } as never),
            ).toEqual([
                "https://eudiplo.example.com",
                "https://idp.example.com/realms/eudiplo",
                "http://keycloak:8080/realms/eudiplo",
            ]);
        },
    );
});

describe("startupMessage", () => {
    it.each([
        [
            true,
            "keycloak",
            "TLS: Enabled, Mode: External OIDC (keycloak)",
        ] as const,
        [
            false,
            "builtin",
            "TLS: Disabled, Mode: Integrated OAuth2 (Client Credentials)",
        ] as const,
    ])(
        "names version, address, TLS (%s) and sign-in mode (%s) in one line",
        (tlsEnabled, authMode, expected) => {
            expect(
                startupMessage({
                    version: "11.4.0",
                    port: 3000,
                    baseUrl: "https://eudiplo.example",
                    tlsEnabled,
                    authMode,
                }),
            ).toBe(
                `EUDIPLO 11.4.0 started on port 3000 (https://eudiplo.example), ${expected}`,
            );
        },
    );
});
