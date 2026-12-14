import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { SessionAuthorization } from "../../../../../../session/domain/session-data.js";

/**
 * The authorization request parameters, shared by the GET /authorize endpoint and the RFC 9126
 * PAR endpoint (which forwards every authorization-request parameter per its Section 2.4).
 *
 * The known OAuth 2.0 / OIDC Core / PKCE / RFC 9396 parameters are listed explicitly so they are
 * typed on the session. Unknown parameters are stripped, not refused: OID4VCI 1.0 Section 5.1.3
 * (and RFC 6749 before it) requires the server to ignore unrecognized request parameters, and
 * the OIDF conformance suite checks exactly that by sending a random one.
 *
 * `.strict()` would reject those requests with 400 unrecognized_keys in the validation pipe —
 * the default (strip) mode is the spec behavior. The parameters below with semantic meaning to
 * the flows this server implements stay typed; the others are accepted and stored with the
 * session for the flows that will (e.g. id_token `nonce` binding).
 */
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
        nonce: z.string().optional(),
        request_uri: z.string().optional(),
        auth_session: z.string().optional(),
        state: z.string().optional(),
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
    .strip();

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
