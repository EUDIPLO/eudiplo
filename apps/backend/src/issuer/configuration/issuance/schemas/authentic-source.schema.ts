import { z } from "zod";
import {
    AttributeIdentifierSchema,
    ClaimSourcePathSchema,
} from "../../credentials/schemas/claim-sources.schema.js";
import {
    SubjectBindingActionSchema,
    SubjectBindingSchema,
} from "../../credentials/schemas/subject-binding.schema.js";

/**
 * An authentic source interface provider (ASIP) per ETSI TS 119 478 clause
 * 6.1, the HTTP / OAuth binding Annex IV of CIR (EU) 2025/1569 refers to:
 * the authorization server the person signs in at, the I2 Verify and I3
 * Retrieve endpoints, EUDIPLO's registered client and how the person who
 * signed in is tied to the wallet holder.
 */

const EndpointSchema = z.url({ protocol: /^https?$/ });

/** A holder binding cannot let a mismatch or a missing claim through. */
const HolderBindingFailureActionSchema = SubjectBindingActionSchema.exclude([
    "issue",
]);

const HolderBindingSchema = SubjectBindingSchema.extend({
    onMismatch: HolderBindingFailureActionSchema.optional().describe(
        "Action when a pair differs: defer or reject (default).",
    ),
    onIncomplete: HolderBindingFailureActionSchema.optional().describe(
        "Action when a claim is missing on either side, or no presented credential is found: defer or reject (default).",
    ),
    from: z
        .enum(["id_token", "access_token"])
        .optional()
        .describe(
            "Where the claims about the person who signed in come from: the verified OpenID Connect ID token (id_token, default; needs jwksUri) or the access token read as a JWT (access_token, for servers without OpenID Connect; RFC 9068 clause 6 advises clients against it).",
        ),
}).describe(
    "Ties the authorization to the wallet holder: a subject-binding rule between the person who signed in at the authentic source and the presented credential. `source` paths are claims of the ID token (or access token), `presented` paths claims of the presented credential. Same outcomes and actions as the subject-binding rule of a credential configuration.",
);

export const AuthenticSourceSchema = z
    .object({
        type: z
            .literal("etsi-119478")
            .describe(
                "ETSI TS 119 478 HTTP / OAuth authentic source interface.",
            ),
        id: z
            .string()
            .min(1)
            .max(255)
            .regex(/^[A-Za-z0-9._-]+$/)
            .describe(
                "Identifier that claim source rules and the authorization step use.",
            ),
        label: z
            .string()
            .max(255)
            .optional()
            .describe("Name of the authentic source shown to people."),
        issuer: EndpointSchema.describe(
            "Issuer identifier of the authorization server.",
        ),
        authorizationEndpoint: EndpointSchema,
        tokenEndpoint: EndpointSchema,
        pushedAuthorizationRequestEndpoint: EndpointSchema.optional().describe(
            "Pushed authorization request endpoint (RFC 9126); used when set.",
        ),
        jwksUri: EndpointSchema.optional().describe(
            "JWKS of the authorization server, to verify ID tokens.",
        ),
        assertionAudience: z
            .enum(["issuer", "token_endpoint"])
            .optional()
            .describe(
                "`aud` of the private_key_jwt client assertion: the issuer identifier (default) or the token endpoint.",
            ),
        requireIssParameter: z
            .boolean()
            .optional()
            .describe(
                "Refuse callbacks without the `iss` parameter (RFC 9207). A callback with an `iss` other than the issuer is always refused.",
            ),
        verifyEndpoint: EndpointSchema.optional().describe(
            "I2 Verify endpoint of the ASIP.",
        ),
        retrieveEndpoint: EndpointSchema.optional().describe(
            "I3 Retrieve endpoint of the ASIP.",
        ),
        clientId: z
            .string()
            .min(1)
            .max(2048)
            .describe("Client ID of EUDIPLO at the authorization server."),
        keyChainId: z
            .string()
            .min(1)
            .describe(
                'ID of a key chain with usage type "access" whose key signs the private_key_jwt client assertions, through its KMS provider. Its public key is the one registered at the authorization server.',
            ),
        sendCertificate: z
            .boolean()
            .optional()
            .describe(
                "Send the key chain's certificate chain (the access certificate) as x5c in the client assertion.",
            ),
        scope: z
            .string()
            .min(1)
            .max(1024)
            .optional()
            .describe(
                'Scope requested at the authorization server. Default "verify retrieve"; "openid" is added when the holder binding reads the ID token.',
            ),
        holderBinding: HolderBindingSchema,
        attributes: z
            .array(
                z
                    .object({
                        path: ClaimSourcePathSchema,
                        attributeIdentifier: AttributeIdentifierSchema,
                        member: z
                            .string()
                            .min(1)
                            .max(256)
                            .optional()
                            .describe(
                                'Member of the `attributeValue` object that holds the claim value, for example "value". Without it, the claim is the whole `attributeValue` object.',
                            ),
                    })
                    .strict(),
            )
            .max(64)
            .optional()
            .describe(
                "Claim path and attribute identifier pairs that I3 Retrieve supplies.",
            ),
    })
    .strict()
    .superRefine((source, ctx) => {
        if (!source.verifyEndpoint && !source.retrieveEndpoint) {
            ctx.addIssue({
                code: "custom",
                path: ["verifyEndpoint"],
                message: "set verifyEndpoint, retrieveEndpoint or both",
            });
        }
        if (
            (source.holderBinding.from ?? "id_token") === "id_token" &&
            !source.jwksUri
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["jwksUri"],
                message: "a holder binding from the ID token needs jwksUri",
            });
        }
        const paths = new Set<string>();
        for (const [index, attribute] of (source.attributes ?? []).entries()) {
            const key = JSON.stringify(attribute.path);
            if (paths.has(key)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["attributes", index, "path"],
                    message: "path is listed twice",
                });
            }
            paths.add(key);
        }
    })
    .describe("ETSI TS 119 478 authentic source.");

export type AuthenticSourceConfig = z.output<typeof AuthenticSourceSchema>;

export const AuthenticSourcesSchema = z
    .array(AuthenticSourceSchema)
    .max(32)
    .superRefine((sources, ctx) => {
        const ids = new Set<string>();
        for (const [index, source] of sources.entries()) {
            if (ids.has(source.id)) {
                ctx.addIssue({
                    code: "custom",
                    path: [index, "id"],
                    message: `authentic source "${source.id}" is listed twice`,
                });
            }
            ids.add(source.id);
        }
    })
    .describe(
        "Authentic sources (ETSI TS 119 478) that claim source rules and the authentic source authorization step of credential configurations name.",
    );
