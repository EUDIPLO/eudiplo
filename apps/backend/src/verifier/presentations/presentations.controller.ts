import {
    Body,
    ConflictException,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    Patch,
    Post,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../audit-log/audit-log-context.util.js";
import { Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import { CredentialIssuerMetadataDto } from "../../issuer/issuance/oid4vci/well-known/dto/credential-issuer-metadata.dto.js";
import { configurationReferencesVisibleTo } from "../../shared/domain/configuration-reference.js";
import { MetadataImportService } from "./configuration/metadata-import.service.js";
import { PresentationConfigService } from "./configuration/presentation-config.service.js";
import {
    PresentationConfigInUseError,
    type PresentationConfigReferenceKind,
    presentationConfigInUseMessage,
} from "./domain/presentation-config-reference.js";
import { PresentationConfigCreateDto } from "./dto/presentation-config-create.dto.js";
import { PresentationConfigInUseDto } from "./dto/presentation-config-in-use.dto.js";
import { PresentationConfigUpdateDto } from "./dto/presentation-config-update.dto.js";
import { ResolveIssuerMetadataDto } from "./dto/resolve-issuer-metadata.dto.js";
import { ResolveSchemaMetadataDto } from "./dto/resolve-schema-metadata.dto.js";
import { ResolveSchemaMetadataJwtDto } from "./dto/resolve-schema-metadata-jwt.dto.js";
import { ResolvedSchemaMetadataResponseDto } from "./dto/resolved-schema-metadata-response.dto.js";
import { PresentationConfig } from "./entities/presentation-config.entity.js";

/** Roles that read each kind of configuration that can name a presentation config. */
const readRoles: Record<PresentationConfigReferenceKind, Role[]> = {
    OidcClient: [Role.PresentationRead],
    IssuanceConfig: [Role.IssuanceRead],
    CredentialConfig: [Role.IssuanceRead],
    IssuancePolicy: [Role.IssuanceRead],
};

/** Why saving a presentation configuration answers 400. */
const INVALID_CONFIGURATION =
    "The configuration is invalid: a field fails validation, a DCQL credential query has no trusted_authorities (unless allowUntrustedIssuers is true), or the imported registration certificate (registration_cert.jwt) is refused because it is not a JWT, is expired or not yet valid, is not issued to the relying party of the access certificate (sub, or intermediary.sub with an intermediary, against its organizationIdentifier for a legal person or serialNumber for a natural person), or does not authorize the requested DCQL credentials (unless allowOverasking is true).";

@ApiTags("Verifier")
@Controller("verifier/config")
export class PresentationManagementController {
    constructor(
        private readonly presentationConfigService: PresentationConfigService,
        private readonly metadataImportService: MetadataImportService,
    ) {}

    /**
     * Returns the presentation request configurations.
     * @returns
     */
    @Secured([Role.PresentationRead])
    @Get()
    configuration(@Token() user: TokenPayload) {
        return this.presentationConfigService.getPresentationConfigs(
            user.entity!.id,
        );
    }

    /**
     * Resolve external OID4VCI issuer metadata server-side.
     * This avoids browser CORS limitations when browsing issuer metadata.
     */
    @Secured([Role.Presentations])
    @Post("issuer-metadata/resolve")
    @ApiOperation({
        summary: "Resolve external issuer metadata",
        description:
            "Fetches OpenID4VCI credential issuer metadata from an external issuer URL on the server side. The response is limited to the members listed here, and its credential_issuer is the requested issuer. A redirect to another origin is refused.",
    })
    @ApiBody({ type: ResolveIssuerMetadataDto })
    @ApiResponse({
        status: 200,
        description: "Resolved credential issuer metadata",
        type: CredentialIssuerMetadataDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "Invalid issuer URL, the metadata could not be loaded or is invalid, or its credential_issuer is not the requested issuer. The server log has the reason of a failed download.",
    })
    async resolveIssuerMetadata(@Body() body: ResolveIssuerMetadataDto) {
        return this.metadataImportService.resolveCredentialIssuerMetadata(
            body.issuerUrl,
        );
    }

    /**
     * Resolve schema metadata server-side and decode its signed JWT payload.
     * This avoids browser CORS limitations when importing schema metadata
     * directly from registrar URLs.
     */
    @Secured([Role.Presentations])
    @Post("schema-metadata/resolve")
    @ApiOperation({
        summary: "Resolve external schema metadata",
        description:
            "Fetches schema metadata from an external URL, extracts signedJwt, validates the JWT payload shape and returns normalized fields for presentation config import. A redirect to another origin is refused. The signature is checked with the certificate in the x5c header of the JWT only: that certificate is not verified, so the response does not show who published the schema.",
    })
    @ApiBody({ type: ResolveSchemaMetadataDto })
    @ApiResponse({
        status: 200,
        description: "Resolved schema metadata import payload",
        type: ResolvedSchemaMetadataResponseDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "Invalid URL, invalid response, or invalid schema metadata JWT",
    })
    async resolveSchemaMetadata(@Body() body: ResolveSchemaMetadataDto) {
        return this.metadataImportService.resolveSchemaMetadata(
            body.schemaMetadataUrl,
        );
    }

    /**
     * Resolve schema metadata JWT directly.
     * This endpoint accepts a signed JWT and resolves it into DCQL and references
     * without requiring a URL fetch. Useful for resolving catalog entries.
     */
    @Secured([Role.Presentations])
    @Post("schema-metadata/resolve-jwt")
    @ApiOperation({
        summary: "Resolve schema metadata JWT",
        description:
            "Resolves a signed schema metadata JWT directly, building DCQL and resolving schema references. Useful for resolving catalog entries without requiring external URL accessibility. The signature is checked with the certificate in the x5c header of the JWT only: that certificate is not verified, so the response does not show who published the schema.",
    })
    @ApiBody({ type: ResolveSchemaMetadataJwtDto })
    @ApiResponse({
        status: 200,
        description: "Resolved schema metadata import payload",
        type: ResolvedSchemaMetadataResponseDto,
    })
    @ApiResponse({
        status: 400,
        description: "Invalid JWT or invalid schema metadata",
    })
    async resolveSchemaMetadataJwt(@Body() body: ResolveSchemaMetadataJwtDto) {
        return this.metadataImportService.resolveSchemaMetadataJwt(
            body.signedJwt,
        );
    }

    /**
     * Create a presentation request configuration. An ID the tenant already
     * uses is refused with 409; change a stored configuration with PATCH.
     * @param config
     * @returns
     */
    @Secured([Role.Presentations])
    @Post()
    @ApiResponse({ status: 201, type: PresentationConfig })
    @ApiResponse({ status: 400, description: INVALID_CONFIGURATION })
    @ApiResponse({
        status: 409,
        description:
            "The tenant already has a presentation configuration with this ID. Change it with PATCH.",
    })
    storePresentationConfig(
        @Body() config: PresentationConfigCreateDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.presentationConfigService.createPresentationConfig(
            user.entity!.id,
            config,
            user,
            requestMeta,
        );
    }

    /**
     * Get a presentation request configuration by its ID.
     * @param id
     * @param user
     * @returns
     */
    @Secured([Role.PresentationRead])
    @Get(":id")
    @ApiResponse({ status: 200, type: PresentationConfig })
    @ApiResponse({
        status: 404,
        description: "The tenant has no presentation config with this ID",
    })
    getConfiguration(@Param("id") id: string, @Token() user: TokenPayload) {
        return this.presentationConfigService.getPresentationConfig(
            id,
            user.entity!.id,
        );
    }

    /**
     * Update a presentation request configuration by its ID.
     * @param id
     * @param config
     * @param user
     * @returns
     */
    @Secured([Role.Presentations])
    @Patch(":id")
    @ApiResponse({ status: 200, type: PresentationConfig })
    @ApiResponse({ status: 400, description: INVALID_CONFIGURATION })
    @ApiResponse({
        status: 404,
        description: "The tenant has no presentation config with this ID",
    })
    updateConfiguration(
        @Param("id") id: string,
        @Body() config: PresentationConfigUpdateDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        return this.presentationConfigService.updatePresentationConfig(
            id,
            user.entity!.id,
            config,
            user,
            requestMeta,
        );
    }

    /**
     * Deletes a presentation request configuration that no other configuration
     * of the tenant names.
     * @param id
     * @returns
     */
    @Secured([Role.Presentations])
    @Delete(":id")
    @ApiResponse({
        status: 204,
        description: "Presentation configuration deleted",
    })
    @ApiResponse({
        status: 404,
        description: "The tenant has no presentation config with this ID",
    })
    @ApiResponse({
        status: 409,
        type: PresentationConfigInUseDto,
        description:
            "OpenID Connect clients, the issuance configuration, credential configs or issuance policies of the tenant still name the presentation config; the response names those the caller may read and counts the others. Sessions do not count",
    })
    @HttpCode(204)
    async deleteConfiguration(
        @Param("id") id: string,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<void> {
        try {
            await this.presentationConfigService.deletePresentationConfig(
                id,
                user.entity!.id,
                user,
                requestMeta,
            );
        } catch (error) {
            if (error instanceof PresentationConfigInUseError) {
                // Configurations the caller may not read are only counted.
                const references = configurationReferencesVisibleTo(
                    error.references,
                    (kind) =>
                        readRoles[kind].some((role) =>
                            user.roles?.includes(role),
                        ),
                );
                throw new ConflictException({
                    errorCode: "PRESENTATION_CONFIG_IN_USE",
                    message: presentationConfigInUseMessage(
                        id,
                        references,
                        (kind) => readRoles[kind],
                    ),
                    references,
                });
            }
            throw error;
        }
    }
}
