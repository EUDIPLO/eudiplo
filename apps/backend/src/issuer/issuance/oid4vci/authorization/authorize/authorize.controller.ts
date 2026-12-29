import {
    BadRequestException,
    Body,
    ConflictException,
    Controller,
    Get,
    Header,
    Headers,
    HttpCode,
    HttpStatus,
    Inject,
    Logger,
    Param,
    Post,
    Query,
    Req,
    Res,
} from "@nestjs/common";
import { ApiBody, ApiConsumes, ApiTags } from "@nestjs/swagger";
import type { HttpMethod, RequestLike } from "@openid4vc/oauth2";
import type { Request, Response } from "express";
import { Span } from "nestjs-otel";
import {
    AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS,
    BeginAuthenticSourceAuthorization,
} from "../../../../authentic-sources/application/begin-authentic-source-authorization.js";
import {
    AUTHENTIC_SOURCE_CALLBACK_URL,
    type AuthenticSourceCallbackUrl,
} from "../../../../authentic-sources/authentic-source-callback-url.js";
import { AuthenticSourceAuthorizationFailed } from "../../../../authentic-sources/domain/authentic-source-authorization.js";
import { toOAuthHttpError } from "../../exceptions/token-error.exception.js";
import {
    OID4VCI_SETTINGS,
    type Oid4vciSettings,
} from "../../oid4vci-settings.js";
import { normalizeRequestHeaders } from "../../util.js";
import {
    AuthorizePushedRequest,
    RequestUriMissing,
} from "../application/authorize-pushed-request.js";
import { ExchangeAccessToken } from "../application/exchange-access-token.js";
import { PushAuthorizationRequest } from "../application/push-authorization-request.js";
import { OAuthError } from "../domain/oauth-error.js";
import { AuthorizeService } from "./authorize.service.js";
import { AuthorizeQueries } from "./dto/authorize-request.dto.js";
import { ParResponseDto } from "./dto/par-response.dto.js";

/**
 * Controller for the OpenID4VCI authorization endpoints of the built-in
 * authorization server: authorization, PAR, token and challenge.
 * Maps application {@link OAuthError}s to OAuth error responses.
 */
@ApiTags("OID4VCI")
@Controller("issuers/:tenantId/authorize")
export class AuthorizeController {
    private readonly logger = new Logger(AuthorizeController.name);

    constructor(
        private readonly authorizeService: AuthorizeService,
        private readonly authorizePushedRequest: AuthorizePushedRequest,
        private readonly pushAuthorizationRequest: PushAuthorizationRequest,
        private readonly exchangeAccessToken: ExchangeAccessToken,
        @Inject(OID4VCI_SETTINGS) private readonly settings: Oid4vciSettings,
        private readonly beginAuthenticSource: BeginAuthenticSourceAuthorization,
        @Inject(AUTHENTIC_SOURCE_CALLBACK_URL)
        private readonly authenticSourceCallbackUrl: AuthenticSourceCallbackUrl,
    ) {}

    /**
     * Endpoint to handle the Authorization Request.
     * @param queries
     * @param res
     */
    @Get()
    async authorize(
        @Query() queries: AuthorizeQueries,
        @Res() res: Response,
        @Param("tenantId") tenantId: string,
    ) {
        // The request_uri of an authentic source authorization step: the
        // person signs in at the authentic source in this browser.
        if (queries.request_uri) {
            const begun = await this.beginAuthenticSource
                .execute(tenantId, queries.request_uri, queries.client_id)
                .catch((error) => {
                    if (error instanceof AuthenticSourceAuthorizationFailed) {
                        if (error.cause)
                            this.logger.warn(
                                `Authentic source authorization not started: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`,
                            );
                        throw new BadRequestException(error.message);
                    }
                    throw error;
                });
            if (begun) {
                res.cookie(begun.cookieName, begun.browserSecret, {
                    httpOnly: true,
                    secure: this.settings.publicUrl.startsWith("https://"),
                    // Lax: the authorization server's redirect back is a
                    // top-level navigation.
                    sameSite: "lax",
                    path: new URL(this.authenticSourceCallbackUrl(tenantId))
                        .pathname,
                    maxAge:
                        AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS * 1000,
                });
                res.set("Cache-Control", "no-store").redirect(
                    HttpStatus.SEE_OTHER,
                    begun.location,
                );
                return;
            }
        }
        const redirectUrl = await this.authorizePushedRequest
            .execute(tenantId, queries)
            .catch((error) => {
                if (error instanceof RequestUriMissing) {
                    throw new ConflictException(error.message);
                }
                throw this.toHttpError(error);
            });
        res.redirect(redirectUrl);
    }

    /**
     * Endpoint to handle the Pushed Authorization Request (PAR).
     * @param body
     * @returns
     */
    @ApiBody({
        description: "Pushed Authorization Request",
        type: AuthorizeQueries,
    })
    @ApiConsumes("application/x-www-form-urlencoded")
    @Post("par")
    @HttpCode(HttpStatus.CREATED)
    @Header("Cache-Control", "no-store")
    par(
        @Param("tenantId") tenantId: string,
        @Body() body: AuthorizeQueries,
        @Req() req: Request,
        @Headers("oauth-client-attestation") clientAttestationJwt?: string,
        @Headers("oauth-client-attestation-pop")
        clientAttestationPopJwt?: string,
    ): Promise<ParResponseDto> {
        const clientAttestation =
            clientAttestationJwt && clientAttestationPopJwt
                ? { clientAttestationJwt, clientAttestationPopJwt }
                : undefined;
        const dpop = req.headers.dpop;

        return this.pushAuthorizationRequest
            .execute({
                tenantId,
                body,
                request: this.requestLike(req),
                dpopJwt: Array.isArray(dpop) ? dpop[0] : dpop,
                clientAttestation,
            })
            .catch((error) => {
                throw this.toHttpError(error);
            });
    }

    /**
     * Endpoint to validate the token request.
     * This endpoint is used to exchange the authorization code for an access token.
     * @param body
     * @param req
     * @returns
     */
    @Post("token")
    @HttpCode(HttpStatus.OK)
    @Header("Cache-Control", "no-store")
    // RFC 6749 Section 5.1 asks for both headers on a token response.
    @Header("Pragma", "no-cache")
    @Span("oid4vci.exchangeAccessToken")
    token(
        @Body() body: any,
        @Req() req: Request,
        @Param("tenantId") tenantId: string,
    ): Promise<any> {
        return this.exchangeAccessToken
            .execute({ tenantId, body, request: this.requestLike(req) })
            .catch((error) => {
                throw this.toHttpError(error);
            });
    }

    /**
     * Client Attestation Challenge Endpoint.
     * Returns a nonce for inclusion in the Client Attestation PoP JWT.
     * @see OAuth2-ATCA07-8
     */
    @Post("challenge")
    @HttpCode(HttpStatus.OK)
    @Header("Cache-Control", "no-store")
    challenge(
        @Param("tenantId") tenantId: string,
    ): Promise<{ attestation_challenge: string }> {
        return this.authorizeService.challengeRequest(tenantId);
    }

    /** The request as the client sent it, for DPoP `htu` and header checks. */
    private requestLike(req: Request): RequestLike {
        return {
            method: req.method as HttpMethod,
            url: `${this.settings.publicUrl}${req.url}`,
            headers: normalizeRequestHeaders(req.headers),
        };
    }

    private toHttpError(error: unknown): unknown {
        return toOAuthHttpError(error, this.logger);
    }
}
