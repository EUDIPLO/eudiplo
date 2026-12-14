import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { SessionAuthorization } from "../../../../../../session/domain/session-data.js";

const AuthorizeQueriesSchema = z
    .object({
        issuer_state: z.string().optional(),
        response_type: z.string().optional(),
        client_id: z.string().optional(),
        redirect_uri: z.string().optional(),
        resource: z.string().optional(),
        scope: z.string().optional(),
        code_challenge: z.string().optional(),
        code_challenge_method: z.string().optional(),
        dpop_jkt: z.string().optional(),
        /**
         * OIDC Core Section 3.1.2.1: the nonce the client (wallet) passes
         * through the authorization request to bind the issued id_token to
         * its session. Sent at PAR per RFC 9126 Section 2.4 and required to
         * be accepted here by the OpenID4VCI HAIP profile.
         */
        nonce: z.string().optional(),
        request_uri: z.string().optional(),
        auth_session: z.string().optional(),
        state: z.string().optional(),
        /**
         * The remaining standard OIDC Core Section 3.1.2.1 authentication
         * request parameters. RFC 9126 Section 2.4 forwards every
         * authorization-request parameter to the PAR endpoint, and wallets
         * (the OIDF conformance suite among them) legitimately send these.
         * They are accepted and stored with the session; the flows this
         * server implements simply do not act on them yet.
         */
        display: z.string().optional(),
        prompt: z.string().optional(),
        max_age: z.number().or(z.string()).optional(),
        ui_locales: z.string().optional(),
        claims_locales: z.string().optional(),
        id_token_hint: z.string().optional(),
        login_hint: z.string().optional(),
        acr_values: z.string().optional(),
        response_mode: z.string().optional(),
        client_secret: z.string().optional(),
        authorization_details: z
            .union([z.string(), z.array(z.unknown())])
            .optional(),
    })
    .strict();

export class AuthorizeQueries
    extends createZodDto(AuthorizeQueriesSchema)
    implements SessionAuthorization
{
    issuer_state?: string;
    response_type?: string;
    client_id?: string;
    redirect_uri?: string;
    resource?: string;
    scope?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    dpop_jkt?: string;
    nonce?: string;
    request_uri?: string;
    auth_session?: string;
    state?: string;
    display?: string;
    prompt?: string;
    max_age?: number | string;
    ui_locales?: string;
    claims_locales?: string;
    id_token_hint?: string;
    login_hint?: string;
    acr_values?: string;
    response_mode?: string;
    client_secret?: string;
    /**
     * RFC 9396 authorization details. When passed via
     * application/x-www-form-urlencoded (PAR) the value is a JSON string; when
     * passed inside a signed request object it can already be an array.
     */
    authorization_details?: string | any[];
}
