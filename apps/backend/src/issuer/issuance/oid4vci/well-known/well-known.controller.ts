import { Controller, Get, Header, Param, Req, Res } from "@nestjs/common";
import {
    ApiHeader,
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type { Request, Response } from "express";
import { MediaType } from "../../../../shared/utils/media-type/media-type.enum.js";
import { JwksResponseDto } from "./dto/jwks-response.dto.js";
import { WellKnownService } from "./well-known.service.js";

/**
 * Controller for the OpenID4VCI well-known endpoints.
 */
@ApiTags("OID4VCI")
@Controller()
export class WellKnownController {
    /**
     * Constructor for WellKnownController.
     * @param wellKnownService
     */
    constructor(private readonly wellKnownService: WellKnownService) {}

    /**
     * The Credential Issuer metadata of a tenant (OpenID4VCI 1.0 Section
     * 12.2.2). A request whose `Accept` header prefers `application/jwt` gets
     * a signed JWT unless `signedMetadata.enabled` of the issuance
     * configuration is false; every other request gets the unsigned JSON
     * document. `Content-Type` names what was returned.
     */
    @ApiOperation({
        summary: "Get OpenID4VCI issuer metadata",
        description:
            "Returns the Credential Issuer metadata as JSON (application/json). A request that prefers application/jwt gets it as a JWT (typ openidvci-issuer-metadata+jwt, x5c header) signed with the tenant's default access key chain, or the one signedMetadata.keyChainId of the issuance configuration names, unless signedMetadata.enabled is false. When signing fails and the request also accepts JSON, the unsigned JSON is returned.",
    })
    @ApiHeader({
        name: "Accept",
        required: false,
        description:
            "application/jwt asks for signed metadata; application/json or no header gives unsigned metadata.",
    })
    @ApiProduces(MediaType.APPLICATION_JSON, MediaType.APPLICATION_JWT)
    @ApiResponse({
        status: 200,
        description:
            "The metadata: JSON, or a signed JWT when requested, unless signedMetadata.enabled is false.",
    })
    @Get(".well-known/openid-credential-issuer/issuers/:tenantId")
    async issuerMetadata(
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
        @Param("tenantId") tenantId: string,
    ) {
        const wantsJwt =
            req.accepts([
                MediaType.APPLICATION_JSON,
                MediaType.APPLICATION_JWT,
            ]) === MediaType.APPLICATION_JWT;
        // The answer depends on the Accept header, for caches as well;
        // set before the call so that error answers carry it too.
        res.vary("Accept");
        // Whether the wallet would also take JSON when signing fails.
        const acceptsJson = req.accepts(MediaType.APPLICATION_JSON) !== false;
        const result = await this.wellKnownService.getIssuerMetadata(
            tenantId,
            wantsJwt,
            acceptsJson,
        );
        res.type(result.mediaType);
        return result.body;
    }

    /**
     * Authorization Server Metadata
     * @returns
     */
    @Get(".well-known/oauth-authorization-server/issuers/:tenantId")
    authzMetadata(@Param("tenantId") tenantId: string) {
        return this.wellKnownService.getAuthzMetadata(tenantId);
    }

    /**
     * Chained Authorization Server Metadata (RFC 8414 alternative path format).
     * Supports discovery via `/.well-known/oauth-authorization-server/:tenantId/chained-as`
     * for wallets that construct the discovery URL per RFC 8414.
     * @returns
     */
    @Get(".well-known/oauth-authorization-server/issuers/:tenantId/chained-as")
    chainedAsMetadata(@Param("tenantId") tenantId: string) {
        return this.wellKnownService.getChainedAsMetadata(tenantId);
    }

    /**
     * Returns the JSON Web Key Set (JWKS) for the authorization server.
     * @returns
     */
    @Header("Content-Type", "application/jwk-set+json")
    @Get(".well-known/jwks.json/issuers/:tenantId")
    getJwks(@Param("tenantId") tenantId: string): Promise<JwksResponseDto> {
        return this.wellKnownService.getJwks(tenantId);
    }

    /**
     * Returns the JSON Web Key Set (JWKS) for the Chained Authorization Server.
     * @returns
     */
    @Header("Content-Type", "application/jwk-set+json")
    @Get(".well-known/jwks.json/issuers/:tenantId/chained-as")
    getChainedAsJwks(
        @Param("tenantId") tenantId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        return this.wellKnownService.getChainedAsJwks(tenantId);
    }

    @Get(
        ".well-known/oauth-authorization-server/issuers/:tenantId/authorization-servers/:authorizationServerId",
    )
    managedAuthorizationServerMetadata(
        @Param("tenantId") tenantId: string,
        @Param("authorizationServerId") authorizationServerId: string,
    ) {
        return this.wellKnownService.getManagedAuthorizationServerMetadata(
            tenantId,
            authorizationServerId,
        );
    }

    @Header("Content-Type", "application/jwk-set+json")
    @Get(
        ".well-known/jwks.json/issuers/:tenantId/authorization-servers/:authorizationServerId",
    )
    managedAuthorizationServerJwks(
        @Param("tenantId") tenantId: string,
        @Param("authorizationServerId") authorizationServerId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        return this.wellKnownService.getManagedAuthorizationServerJwks(
            tenantId,
            authorizationServerId,
        );
    }
}
