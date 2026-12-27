import { Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
    Audited,
    NOT_CHANGED,
} from "../../../../../audit-log/audited.decorator.js";
import { Role } from "../../../../../auth/roles/role.enum.js";
import { Secured } from "../../../../../auth/secure.decorator.js";
import {
    Token,
    type TokenPayload,
} from "../../../../../auth/token.decorator.js";
import {
    auditedSessionId,
    SessionIdPipe,
} from "../../../../../session/session-id.pipe.js";
import { sessionConfigLimits } from "../../../../../session/session-scope.js";
import { RevokeRefreshGrant } from "../application/revoke-refresh-grant.js";

/**
 * Sealed refresh grants (`refreshTokenClaims: "token"`) of the tenant's
 * issuance sessions, next to the other session actions.
 */
@ApiTags("Session")
@Controller("session")
export class RefreshGrantsController {
    constructor(
        @Inject(RevokeRefreshGrant)
        private readonly revokeRefreshGrant: RevokeRefreshGrant,
    ) {}

    @Post(":id/revoke-refresh")
    // Stopping the renewal of credentials is an issuer action of its own,
    // like changing their status.
    @Secured([Role.CredentialStatus])
    @ApiParam({
        name: "id",
        description:
            "Any issuance session of the grant: the first one or one a refresh created",
        type: String,
    })
    @ApiOperation({
        summary: "Stop the refresh grant of an issuance session",
        description:
            'Stops the refresh grant whose refresh token carries the claims (`refreshTokenClaims: "token"`) that the issuance session belongs to: the wallet\'s refresh token is refused with `invalid_grant` from now on, on the built-in, chained and OID4VP authorization servers alike. Credentials already issued keep their status; to revoke them, use `POST /session/revoke`. Revoking or suspending a credential of the grant stops or holds it as well, unless EUDIPLO had already revoked that credential because it was renewed. A client limited to some credential configurations (`allowedIssuanceConfigs`) can stop only grants of sessions within them. Repeating the request changes nothing and is not recorded again. Recorded in the audit log as `refresh_grant_revoked`.',
    })
    @ApiResponse({ status: 204, description: "The grant is stopped" })
    @ApiResponse({
        status: 404,
        description:
            "No issuance session with this ID in the tenant, or one of a configuration outside the client's limits",
    })
    @ApiResponse({
        status: 409,
        description:
            'The session belongs to no refresh grant that carries the claims: its authorization server did not use `refreshTokenClaims: "token"`, or the wallet got no refresh token',
    })
    @HttpCode(204)
    @Audited("refresh_grant_revoked", {
        // The grant, which the answer leaves out.
        objectId: ({ result }) =>
            typeof result === "string" ? result : undefined,
        details: (call) => ({ sessionId: auditedSessionId(call) }),
    })
    async revoke(
        @Param("id", SessionIdPipe) id: string,
        @Token() token: TokenPayload,
    ): Promise<string | typeof NOT_CHANGED> {
        const grantId = await this.revokeRefreshGrant.execute({
            tenantId: token.entity!.id,
            sessionId: id,
            limits: sessionConfigLimits(token),
        });
        // A grant stopped already is not recorded again.
        return grantId ?? NOT_CHANGED;
    }
}
