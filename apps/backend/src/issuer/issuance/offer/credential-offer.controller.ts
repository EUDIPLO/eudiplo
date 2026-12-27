import {
    Body,
    Controller,
    ForbiddenException,
    Inject,
    Post,
    Res,
} from "@nestjs/common";
import {
    ApiBody,
    ApiExtraModels,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import { Response } from "express";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import { configsOutsideAllowList } from "../../../auth/client/domain/config-allow-list.js";
import { Role } from "../../../auth/roles/role.enum.js";
import {
    REFERENCED_BY_OTHER_SIDE,
    sidesManagedBy,
} from "../../../auth/roles/shared-resource-access.js";
import { Secured } from "../../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../../auth/token.decorator.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../../../platform/secrets/application/secret-references.js";
import { ResponseType } from "../../../verifier/oid4vp/dto/presentation-request.dto.js";
import { assertNoRequestWebhookReference } from "../../../webhook/stored-webhook-secret.js";
import {
    FlowType,
    OfferRequestDto,
    OfferResponse,
} from "../oid4vci/dto/offer-request.dto.js";
import { Oid4vciService } from "../oid4vci/oid4vci.service.js";

@ApiTags("Issuer")
@ApiExtraModels(OfferResponse)
@Secured([Role.IssuanceOffer])
@Controller("issuer/offer")
export class CredentialOfferController {
    constructor(
        private readonly oid4vciService: Oid4vciService,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
    ) {}

    /**
     * Create an offer for a credential.
     * @param res
     * @param body
     */
    @ApiResponse({
        description: "JSON response",
        status: 201,
        content: {
            "application/json": {
                schema: { $ref: "#/components/schemas/OfferResponse" },
            },
            "image/png": { schema: { type: "string", format: "binary" } },
        },
    })
    @ApiResponse({
        status: 403,
        description: `The client's allow-list does not cover a credential configuration of the offer. Or (errorCode ${REFERENCED_BY_OTHER_SIDE}) \`webhookEndpointId\` names an endpoint that is recorded for the presentation side alone (its \`sides\`), and the caller lacks presentation:manage; the message names the missing role. Naming an endpoint in an offer records the issuance side on it.`,
    })
    @ApiProduces("application/json", "image/png")
    @ApiBody({
        type: OfferRequestDto,
        examples: {
            uri: {
                summary: "URI",
                value: {
                    response_type: ResponseType.URI,
                    credentialConfigurationIds: ["pid"],
                    flow: FlowType.PRE_AUTH_CODE,
                } as OfferRequestDto,
            },
        },
    })
    @Post()
    async getOffer(
        @Res() res: Response,
        @Body() body: OfferRequestDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ) {
        // The client's allow-list, when it has one, limits the configurations;
        // an empty list allows none.
        const unauthorized = configsOutsideAllowList(
            user.client?.allowedIssuanceConfigs,
            body.credentialConfigurationIds,
        );
        if (unauthorized.length > 0) {
            throw new ForbiddenException(
                `Client is not authorized to use issuance config(s): ${unauthorized.join(", ")}`,
            );
        }

        for (const [id, source] of Object.entries(
            body.credentialClaims ?? {},
        )) {
            if (source.type === "webhook")
                assertNoRequestWebhookReference(
                    this.secrets,
                    source.webhook,
                    `credentialClaims.${id}.webhook`,
                );
        }

        const values = await this.oid4vciService.createOffer(
            user.entity!.id,
            body,
            {
                manages: sidesManagedBy(user.roles),
                actor: resolveAuditActor(user),
                requestId: requestMeta?.requestId,
            },
        );

        res.send(values);
    }
}
