import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { SessionAuthorization } from "../../../../../../session/domain/session-data.js";

/** Upper bound for the OIDC Core request parameters the server stores but does not act on. */
const OIDC_PARAMETER_MAX_LENGTH = 2048;
/** `id_token_hint` carries a whole ID token, so it gets more room. */
const ID_TOKEN_HINT_MAX_LENGTH = 8192;

const oidcParameter = (maxLength = OIDC_PARAMETER_MAX_LENGTH) =>
    z.string().max(maxLength).optional();

/**
 * The authorization request parameters, shared by the GET /authorize endpoint and the RFC 9126
 * PAR endpoint (which forwards every authorization-request parameter per its Section 2.4).
 *
 * Unknown parameters are stripped, not refused: OID4VCI 1.0 Section 5.1.3 and RFC 6749
 * Section 3.1 require the server to ignore unrecognized request parameters, and the OIDF
 * conformance suite checks this by sending a random one.
 *
 * The OIDC Core Section 3.1.2.1 parameters (`nonce`, `prompt`, `max_age` and so on) are kept
 * with the session but nothing acts on them yet. Client credentials such as `client_secret` are
 * not listed, so they are dropped and never stored.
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
        nonce: oidcParameter(),
        request_uri: z.string().optional(),
        auth_session: z.string().optional(),
        state: z.string().optional(),
        display: oidcParameter(),
        prompt: oidcParameter(),
        max_age: z.coerce.number().int().nonnegative().optional(),
        ui_locales: oidcParameter(),
        claims_locales: oidcParameter(),
        id_token_hint: oidcParameter(ID_TOKEN_HINT_MAX_LENGTH),
        login_hint: oidcParameter(),
        acr_values: oidcParameter(),
        response_mode: oidcParameter(),
        authorization_details: z
            .union([z.string(), z.array(z.unknown())])
            .optional(),
    })
    .strip();

/*
 * The schema decides what is stored, so it must list exactly the fields of SessionAuthorization:
 * a field missing from the schema would otherwise be stripped without any error.
 */
type SchemaKeys = keyof z.output<typeof AuthorizeQueriesSchema>;
type SessionKeys = keyof SessionAuthorization;
const schemaMatchesSessionAuthorization: [
    Exclude<SchemaKeys, SessionKeys> | Exclude<SessionKeys, SchemaKeys>,
] extends [never]
    ? true
    : false = true;
void schemaMatchesSessionAuthorization;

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
    max_age?: number;
    ui_locales?: string;
    claims_locales?: string;
    id_token_hint?: string;
    login_hint?: string;
    acr_values?: string;
    response_mode?: string;
    /**
     * RFC 9396 authorization details. When passed via
     * application/x-www-form-urlencoded (PAR) the value is a JSON string; when
     * passed inside a signed request object it can already be an array.
     */
    authorization_details?: string | any[];
}
