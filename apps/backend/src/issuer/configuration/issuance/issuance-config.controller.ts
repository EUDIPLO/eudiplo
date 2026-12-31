import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditMeta } from "../../../audit-log/audit-log-context.util.js";
import { Role } from "../../../auth/roles/role.enum.js";
import { Secured } from "../../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../../auth/token.decorator.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import { createConfigBodyPipe } from "../../../shared/common/zod/zod-schema.util.js";
import {
    assertUpstreamSecretsKeptOnlyForSameIssuer,
    redactSecretsShowing,
    restoreSecrets,
} from "../../../shared/utils/write-only-secrets.util.js";
import type { IssuanceConfiguration } from "./domain/issuance-configuration.js";
import { UpdateIssuanceDto } from "./dto/update-issuance.dto.js";
import { IssuanceConfig } from "./entities/issuance-config.entity.js";
import { IssuanceService } from "./issuance.service.js";
import { IssuanceConfigSchema } from "./schemas/issuance.schema.js";

/**
 * Fields a GET response adds to the configuration. 9.x also returned
 * `registrationCertificateCache`; it is still stripped from a body saved
 * from such a response.
 */
const readOnly = [
    "tenantId",
    "tenant",
    "registrationCertificateCache",
    "createdAt",
    "updatedAt",
];

/**
 * Upstream client secrets of chained servers are write-only: a literal is
 * returned as `<redacted>`, which keeps the stored secret of the server with
 * the same id; a secret reference is no secret and returned as written.
 */
const SECRET = "authorizationServers.*.upstream.clientSecret";

@ApiTags("Issuer")
@Secured([Role.Issuances])
@Controller("issuer/config")
export class IssuanceConfigController {
    constructor(
        private readonly issuanceService: IssuanceService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
    ) {}

    /** The configuration for a response: a reference shown, a secret not. */
    private redact(config: IssuanceConfiguration): IssuanceConfiguration {
        return redactSecretsShowing(
            config,
            (value) => this.secrets.isShown(value),
            SECRET,
        );
    }

    /**
     * Returns the issuance configuration of this tenant. Without a stored one,
     * `issuance:manage` stores and returns the default; a caller that only
     * reads gets the default without storing it.
     * @returns
     */
    @Secured([Role.IssuanceRead])
    @Get()
    @ApiOperation({
        summary: "Get issuance configuration",
        description:
            "Without a stored configuration, a caller with `issuance:manage` stores the default and gets it; a caller that only reads (`issuance:read`) gets the default without storing it.",
    })
    @ApiResponse({ status: 200, type: IssuanceConfig })
    async getIssuanceConfigurations(
        @Token() user: TokenPayload,
    ): Promise<IssuanceConfiguration> {
        return this.redact(
            await this.issuanceService.getIssuanceConfigurationOrDefault(
                user.entity!.id,
                { store: user.roles?.includes(Role.Issuances) ?? false },
            ),
        );
    }

    /**
     * Stores the issuance configuration for this tenant.
     * @param config
     * @returns
     */
    @Post()
    @ApiOperation({ summary: "Create or replace issuance configuration" })
    @ApiBody({ type: UpdateIssuanceDto })
    @ApiResponse({ status: 200, type: IssuanceConfig })
    @ApiResponse({
        status: 400,
        description:
            "The body is invalid, the built-in authorization server would no longer require the wallet attestation that credential configurations with revokeWithWalletUnit rely on, or authorizationServers removes or renames an entry that a credential configuration names in its authorizationServers",
    })
    async storeIssuanceConfiguration(
        // The stored configuration is updated field by field.
        @Body(
            createConfigBodyPipe(IssuanceConfigSchema, {
                readOnly,
                partial: true,
            }),
        )
        config: UpdateIssuanceDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ) {
        const stored = await this.issuanceService
            .getIssuanceConfiguration(user.entity!.id)
            .catch(() => undefined);
        assertUpstreamSecretsKeptOnlyForSameIssuer(
            config.authorizationServers,
            stored?.authorizationServers,
        );
        return this.redact(
            await this.issuanceService.storeIssuanceConfiguration(
                user.entity!.id,
                restoreSecrets(config, stored, SECRET),
                user,
                requestMeta,
            ),
        );
    }
}
