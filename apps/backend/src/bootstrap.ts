import { writeFileSync } from "node:fs";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Logger } from "nestjs-pino";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";
import { AppModule } from "./app.module.js";
import { AUTH_SETTINGS, type AuthSettings } from "./auth/auth-settings.js";
import {
    configureBodyParsers,
    configureCors,
    configureDocsHeaders,
    createOpenApiDocument,
    docsConnectUrls,
    filterOpenApiPaths,
    GLOBAL_PREFIX_EXCLUSIONS,
    ROUTE_CONFLICT_POLICY,
    securityHeadersOptions,
    signInMode,
    startupMessage,
} from "./main.helpers.js";
import { loadTlsOptions } from "./platform/config/tls-options.js";
import { ValidationErrorFilter } from "./shared/common/filters/validation-error.filter.js";
import { createAppValidationPipe } from "./shared/common/zod/zod-schema.util.js";
import { splitCommaSeparatedList } from "./shared/domain/comma-separated-list.js";
import { oidcDiscoveryUrl } from "./shared/domain/oidc-discovery-url.js";
import { registerTolerantX509Extensions } from "./shared/utils/x509-tolerant-extensions.js";

export interface BootstrapOptions {
    /** Called once the application exists, e.g. to close it on a signal. */
    onApplicationCreated?: (app: INestApplication) => void;
}

/**
 * Bootstrap function to initialize the NestJS application.
 */
export async function bootstrap(options: BootstrapOptions = {}) {
    // Tolerate malformed X.509 extensions (e.g. the nested-Extension
    // issuerAltName in the EU AV reference certificates) before any
    // certificate is parsed.
    registerTolerantX509Extensions();

    // Load TLS options if configured. Fails startup when TLS is enabled but
    // the certificate or key cannot be loaded, instead of falling back to HTTP.
    const tlsOptions = await loadTlsOptions();
    const isTlsEnabled = tlsOptions !== undefined;

    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        bufferLogs: true,
        snapshot: true,
        httpsOptions: tlsOptions,
        routeConflictPolicy: ROUTE_CONFLICT_POLICY,
    });
    options.onApplicationCreated?.(app);

    // First, so that every response carries them, errors and 404s included.
    app.useSecurityHeaders(securityHeadersOptions(isTlsEnabled));
    configureBodyParsers(app);

    // Global route prefix: all management endpoints under /api/,
    // protocol endpoints (wallet-facing) stay at root for compliance
    app.setGlobalPrefix("api", { exclude: GLOBAL_PREFIX_EXCLUSIONS });

    // Global exception filter for ValidationError
    app.useGlobalFilters(
        new ValidationErrorFilter(),
        new AllExceptionsFilter(),
    );

    // Use Pino logger for all NestJS logging (including built-in Logger instances)
    // This ensures LOG_LEVEL env var is respected across all services
    app.useLogger(app.get(Logger));

    app.useGlobalPipes(createAppValidationPipe());

    const configService = app.get(ConfigService);
    const publicUrl = configService.getOrThrow<string>("PUBLIC_URL");

    const corsOrigins = splitCommaSeparatedList(
        configService.get<string>("CORS_ORIGINS"),
    );
    configureCors(app, corsOrigins);

    const authSettings = app.get<AuthSettings>(AUTH_SETTINGS);

    // ── Management API OpenAPI config ────────────────────────────────
    const managementConfigBuilder = new DocumentBuilder()
        .setTitle("EUDIPLO Management API")
        .setDescription(
            "API for managing credentials, sessions, keys, and configurations. " +
                "All endpoints require OAuth2 authentication.",
        )
        .setExternalDoc("Documentation", "https://docs.eudiplo.dev/")
        .setOpenAPIVersion("3.1.0")
        .setVersion(process.env.VERSION ?? "main");

    if (authSettings.mode !== "builtin") {
        managementConfigBuilder.addOAuth2(
            {
                type: "openIdConnect",
                openIdConnectUrl: oidcDiscoveryUrl(authSettings.internalIssuer),
            },
            "oauth2",
        );
    } else if (publicUrl) {
        managementConfigBuilder.addOAuth2(
            {
                type: "oauth2",
                flows: {
                    clientCredentials: {
                        tokenUrl: `${publicUrl}/api/oauth2/token`,
                        scopes: {},
                    },
                },
            },
            "oauth2",
        );
    }

    const managementDocConfig = managementConfigBuilder.build();

    // ── Protocol API OpenAPI config ──────────────────────────────────
    const protocolDocConfig = new DocumentBuilder()
        .setTitle("EUDIPLO Protocol API")
        .setDescription(
            "Wallet-facing protocol endpoints for OID4VCI, OID4VP, and related standards. " +
                "These endpoints are public and secured at the protocol level (DPoP, Wallet Attestation, etc.).",
        )
        .setExternalDoc("Documentation", "https://docs.eudiplo.dev/")
        .setOpenAPIVersion("3.1.0")
        .setVersion(process.env.VERSION ?? "main")
        .build();

    // ── Document factories ───────────────────────────────────────────
    const fullDocFactory = () =>
        createOpenApiDocument(app, managementDocConfig);

    const managementDocFactory = () =>
        filterOpenApiPaths(fullDocFactory(), (path) =>
            path.startsWith("/api/"),
        );

    const protocolDocFactory = () =>
        filterOpenApiPaths(
            createOpenApiDocument(app, protocolDocConfig),
            (path) => !path.startsWith("/api/"),
        );

    if (process.env.DOC_GENERATE) {
        writeFileSync(
            "swagger-management.json",
            JSON.stringify(managementDocFactory(), null, 2),
        );
        writeFileSync(
            "swagger-protocol.json",
            JSON.stringify(protocolDocFactory(), null, 2),
        );
        process.exit();
    } else {
        const sharedSwaggerOptions = {
            swaggerOptions: {
                persistAuthorization: true,
                displayRequestDuration: true,
                filter: true,
                showExtensions: true,
                showCommonExtensions: true,
                tryItOutEnabled: true,
                deepLinking: true,
                displayOperationId: false,
                defaultModelsExpandDepth: 1,
                defaultModelExpandDepth: 1,
                docExpansion: "list",
                operationsSorter: "alpha",
                tagsSorter: "alpha",
            },
        };

        configureDocsHeaders(app, docsConnectUrls(publicUrl, authSettings));

        SwaggerModule.setup("/api/docs", app, managementDocFactory, {
            ...sharedSwaggerOptions,
            customSiteTitle: "EUDIPLO Management API",
        });

        SwaggerModule.setup("/docs", app, protocolDocFactory, {
            ...sharedSwaggerOptions,
            customSiteTitle: "EUDIPLO Protocol API",
        });

        const logger =
            app.getHttpAdapter().getInstance().locals?.logger || console;

        await app.listen(process.env.PORT ?? 3000).then(() => {
            const port = process.env.PORT ?? 3000;
            const publicUrl = configService.get<string>("PUBLIC_URL");
            const version = process.env.VERSION ?? "main";
            const nodeEnv = process.env.NODE_ENV ?? "development";
            const protocol = isTlsEnabled ? "https" : "http";
            const baseUrl = publicUrl || `${protocol}://localhost:${port}`;

            if (configService.get<string>("LOG_FORMAT") === "json") {
                // The banner below is plain text over many lines.
                app.get(Logger).log(
                    startupMessage({
                        version,
                        port,
                        baseUrl,
                        tlsEnabled: isTlsEnabled,
                        authMode: authSettings.mode,
                    }),
                    "Bootstrap",
                );
                return;
            }

            logger.log("");
            logger.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
            logger.log("🚀 EUDIPLO Service Started Successfully");
            logger.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
            logger.log(`📦 Version:        ${version}`);
            logger.log(`🌍 Environment:    ${nodeEnv}`);
            logger.log(`🔌 Port:           ${port}`);
            logger.log(
                `🔒 TLS:            ${isTlsEnabled ? "Enabled" : "Disabled (use reverse proxy for HTTPS)"}`,
            );
            logger.log(`🌐 Public URL:     ${publicUrl || "Not configured"}`);
            const corsStatus =
                corsOrigins.length > 0
                    ? `Management API restricted to ${corsOrigins.length} origin(s)`
                    : "All origins allowed";
            logger.log(`🔀 CORS:           ${corsStatus}`);
            logger.log("");
            logger.log("📚 API Documentation:");
            logger.log(`   → Management:   ${baseUrl}/api/docs`);
            logger.log(`   → Protocol:     ${baseUrl}/docs`);
            logger.log(`   → Full Docs:    https://docs.eudiplo.dev/`);
            logger.log("");
            logger.log("🏥 Health Check:");
            logger.log(`   → Endpoint:     ${baseUrl}/health`);
            logger.log("");
            logger.log("🔐 Authentication:");
            logger.log(`   → Mode:         ${signInMode(authSettings.mode)}`);
            if (authSettings.mode !== "builtin") {
                logger.log(`   → Provider:     ${authSettings.issuer}`);
            } else {
                logger.log(`   → Token URL:    ${publicUrl}/api/oauth2/token`);
            }
        });
    }
}
