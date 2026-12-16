import { Controller, Get, INestApplication, Post } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { App } from "supertest/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    configureBodyParsers,
    configureCors,
    GLOBAL_PREFIX_EXCLUSIONS,
    isManagementApiPath,
    ROUTE_CONFLICT_POLICY,
} from "./main.helpers.js";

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

const ALLOWED = "https://console.example.com";
const OTHER = "https://evil.example.com";

async function createApp(allowedOrigins: string[]) {
    const moduleRef = await Test.createTestingModule({
        controllers: [
            ManagementController,
            ProtocolController,
            CertificateChainController,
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
    it("reads both encrypted request media types as text before JSON, with a 10 MB limit", () => {
        const useBodyParser = vi.fn();
        configureBodyParsers({ useBodyParser } as never);
        expect(useBodyParser.mock.calls).toEqual([
            [
                "text",
                {
                    type: [
                        "application/jwt",
                        "application/openid4vci-credential-request+jwt",
                    ],
                    limit: "10mb",
                },
            ],
            ["json", { limit: "10mb" }],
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
