import { z } from "zod";
import { SecretFieldValueSchema } from "../../../../platform/secrets/tenant-secrets/schemas/secret-ref.schema.js";
import { trustMarkType } from "../../../../trust/domain/trust-mark.js";
import { RevocationCheckMode } from "../../../../trust/types.js";
import {
    FEDERATION_ENTITY_TYPES,
    federationEntityIdProblem,
} from "../domain/own-federation-entity.js";
import { REMOVED_CHAINED_VP_MESSAGE } from "../domain/removed-authorization-servers.js";
import { AuthenticSourcesSchema } from "./authentic-source.schema.js";
import { WalletInitiatedRedirectUrisSchema } from "./wallet-initiated-redirect-uris.schema.js";

const ChainedAsTokenConfigSchema = z
    .object({
        lifetimeSeconds: z.coerce
            .number()
            .min(60)
            .optional()
            .describe("Access token lifetime in seconds."),
        signingKeyId: z
            .string()
            .min(1)
            .optional()
            .describe(
                'ID of a key chain with usage type "authorizationServer" that signs the issued access tokens. Without it, the tenant\'s authorization server key chain signs them.',
            ),
        refreshTokenEnabled: z
            .boolean()
            .optional()
            .describe("Enable issuing refresh tokens."),
        refreshTokenExpiresInSeconds: z.coerce
            .number()
            .min(60)
            .optional()
            .describe("Refresh token lifetime in seconds."),
        refreshTokenClaims: z
            .enum(["session", "token"])
            .optional()
            .describe(
                'Where a refresh resolves the claims. "session" (default): from the issuance session, so a refresh works only while the session keeps its claims. "token": the token endpoint resolves the claims once and seals them, encrypted, into the refresh token, so a refresh issues the same claims after the session is deleted.',
            ),
    })
    .describe("Token issuance settings for authorization servers.")
    .strict()
    .refine(
        (token) =>
            token.refreshTokenClaims !== "token" ||
            token.refreshTokenEnabled !== false,
        {
            message:
                'refreshTokenClaims "token" needs refresh tokens: remove refreshTokenEnabled: false.',
            path: ["refreshTokenClaims"],
        },
    );

const UpstreamOidcConfigSchema = z
    .object({
        issuer: z.url().describe("Upstream OIDC issuer URL."),
        clientId: z
            .string()
            .min(1)
            .describe("Client id for upstream OIDC authentication."),
        clientSecret: SecretFieldValueSchema.optional().describe(
            'Optional client secret for upstream OIDC authentication, or `{ "secretRef": "<id>" }` to use a secret of the tenant.',
        ),
        scopes: z
            .array(z.string().min(1))
            .optional()
            .describe("Optional scopes requested from the upstream issuer."),
    })
    .describe("OIDC upstream settings for chained authorization server mode.")
    .strict();

const SpkiPemSchema = z
    .string()
    .trim()
    .regex(
        /^\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/,
        "Expected a PEM public key (-----BEGIN PUBLIC KEY-----)",
    );

const WalletProviderTrustListRefSchema = z
    .object({
        trustListId: z.string().trim().min(1).optional(),
        url: z
            .url()
            .optional()
            .describe("URL of the wallet provider trust list."),
        verifierKey: z
            .record(z.string(), z.unknown())
            .optional()
            .describe(
                "Optional verifier key material used for trust list verification.",
            ),
        verifierKeyPem: SpkiPemSchema.optional().describe(
            "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
        ),
        verifierX509Der: z
            .string()
            .optional()
            .describe("Optional verifier certificate in DER/base64 form."),
    })
    .describe("Wallet provider trust list reference.")
    .strict()
    .refine(
        (ref) =>
            !!ref.trustListId ||
            (!!ref.url &&
                (!!ref.verifierKey ||
                    !!ref.verifierKeyPem ||
                    !!ref.verifierX509Der)),
        {
            message:
                "Provide a managed trustListId or a URL with verifier material",
        },
    );

const WalletAttestationAuthorizationServerSchema = {
    walletAttestationRequired: z
        .boolean()
        .optional()
        .describe("Require wallet attestation for this authorization server."),
    walletProviderTrustLists: z
        .array(WalletProviderTrustListRefSchema)
        .optional()
        .describe(
            "Optional wallet provider trust list references for this authorization server.",
        ),
    walletAttestationStatusCheckMode: z
        .enum(RevocationCheckMode)
        .optional()
        .describe(
            "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
        ),
};

const ExternalAuthorizationServerConfigSchema = z
    .object({
        type: z
            .literal("external")
            .describe("Use an externally managed authorization server."),
        id: z.string().min(1).describe("Authorization server identifier."),
        issuer: z
            .url()
            .describe("Issuer URL for the external authorization server."),
        sessionBinding: z
            .object({
                method: z
                    .literal("access_token_claim")
                    .describe(
                        "Read the correlation value from a configured access-token claim.",
                    ),
                claim: z
                    .string()
                    .min(1)
                    .describe(
                        "Claim name that contains the issuance-session correlation value.",
                    ),
            })
            .optional()
            .describe(
                "Explicit mapping from an external access-token claim to an existing issuance session.",
            ),
        label: z
            .string()
            .optional()
            .describe("Optional display label for UI selection."),
        enabled: z
            .boolean()
            .optional()
            .describe("Whether this authorization server entry is enabled."),
    })
    .describe("External authorization server configuration.")
    .strict();

const Oid4VpAuthorizationServerConfigSchema = z
    .object({
        type: z
            .literal("oid4vp")
            .describe("Use OID4VP-based authorization server chaining."),
        id: z.string().min(1).describe("Authorization server identifier."),
        presentationConfigId: z
            .string()
            .min(1)
            .describe(
                "Presentation configuration id used during authorization.",
            ),
        immediateWalletRedirect: z
            .boolean()
            .optional()
            .describe(
                "Redirect wallets immediately after authorization response creation.",
            ),
        token: ChainedAsTokenConfigSchema.optional().describe(
            "Optional token issuance settings.",
        ),
        requireDPoP: z
            .boolean()
            .optional()
            .describe("Require DPoP proofs for token/credential requests."),
        walletInitiatedRedirectUris:
            WalletInitiatedRedirectUrisSchema.optional().describe(
                "Redirect URIs of wallets that may start without a credential offer (wallet-initiated), compared exactly. Unset: only requests that redeem an offer are accepted. Every user who passes this server's presentation with such a wallet can request the enabled credential configurations.",
            ),
        ...WalletAttestationAuthorizationServerSchema,
        label: z
            .string()
            .optional()
            .describe("Optional display label for UI selection."),
        enabled: z
            .boolean()
            .optional()
            .describe("Whether this authorization server entry is enabled."),
    })
    .describe("OID4VP authorization server configuration.")
    .strict();

const ChainedAuthorizationServerConfigSchema = z
    .object(
        {
            type: z
                .literal("chained")
                .describe("Use upstream OIDC as authorization source."),
            id: z.string().min(1).describe("Authorization server identifier."),
            upstream: UpstreamOidcConfigSchema.describe(
                "Upstream OIDC connection settings.",
            ),
            token: ChainedAsTokenConfigSchema.optional().describe(
                "Optional token issuance settings.",
            ),
            requireDPoP: z
                .boolean()
                .optional()
                .describe("Require DPoP proofs for token/credential requests."),
            walletInitiatedRedirectUris:
                WalletInitiatedRedirectUrisSchema.optional().describe(
                    "Redirect URIs of wallets that may start without a credential offer (wallet-initiated), compared exactly. Unset: only requests that redeem an offer are accepted. Every user who passes this server's login with such a wallet can request the enabled credential configurations.",
                ),
            ...WalletAttestationAuthorizationServerSchema,
            label: z
                .string()
                .optional()
                .describe("Optional display label for UI selection."),
            enabled: z
                .boolean()
                .optional()
                .describe(
                    "Whether this authorization server entry is enabled.",
                ),
        },
        {
            // Point configurations of the removed `vp` option to `oid4vp`.
            error: (issue) =>
                issue.code === "unrecognized_keys" && issue.keys.includes("vp")
                    ? REMOVED_CHAINED_VP_MESSAGE
                    : undefined,
        },
    )
    .describe("Chained authorization server configuration.")
    .strict();

const BuiltInAuthorizationServerConfigSchema = z
    .object({
        type: z
            .literal("built-in")
            .describe("Use EUDIPLO built-in authorization server."),
        id: z.string().min(1).describe("Authorization server identifier."),
        token: ChainedAsTokenConfigSchema.optional().describe(
            "Optional token issuance settings.",
        ),
        requireDPoP: z
            .boolean()
            .optional()
            .describe("Require DPoP proofs for token/credential requests."),
        ...WalletAttestationAuthorizationServerSchema,
        label: z
            .string()
            .optional()
            .describe("Optional display label for UI selection."),
        enabled: z
            .boolean()
            .optional()
            .describe("Whether this authorization server entry is enabled."),
    })
    .describe("Built-in authorization server configuration.")
    .strict();

const ManagedAuthorizationServerSchema = z
    .discriminatedUnion("type", [
        ExternalAuthorizationServerConfigSchema,
        Oid4VpAuthorizationServerConfigSchema,
        ChainedAuthorizationServerConfigSchema,
        BuiltInAuthorizationServerConfigSchema,
    ])
    .describe("Supported authorization server configurations.");

const DisplayLogoSchema = z
    .object({
        uri: z.string().min(1).describe("Logo URI."),
        alt_text: z
            .string()
            .optional()
            .describe("Optional localized alternative text."),
    })
    .describe("Display logo metadata.")
    .catchall(z.unknown());

const DisplayInfoSchema = z
    .object({
        name: z.string().optional().describe("Issuer display name."),
        locale: z
            .string()
            .optional()
            .describe("Locale tag for this display entry."),
        logo: DisplayLogoSchema.optional().describe(
            "Optional issuer logo metadata.",
        ),
    })
    .describe("Localized issuer display metadata.")
    .catchall(z.unknown());

const FederationTrustAnchorConfigSchema = z
    .object({
        entityId: z
            .string()
            .min(1)
            .describe("Federation trust anchor entity id."),
        entityConfigurationUri: z
            .url()
            .describe("Entity configuration URI for the trust anchor."),
    })
    .describe("Trust anchor reference for OpenID Federation.")
    .strict();

const HttpsUrlSchema = z.url({ protocol: /^https$/ });

const FederationEntityMetadataSchema = z
    .object({
        organization_name: z.string().min(1).optional(),
        contacts: z.array(z.string().min(1)).min(1).optional(),
        logo_uri: HttpsUrlSchema.optional(),
        policy_uri: HttpsUrlSchema.optional(),
        homepage_uri: HttpsUrlSchema.optional(),
    })
    .describe("Informational metadata of the federation entity.")
    .strict();

const UNSUPPORTED_FEDERATION_ROLE =
    "Only the federation role 'leaf' is supported: EUDIPLO does not act as a trust anchor or intermediate";
const UNSUPPORTED_FEDERATION_SIGNING_POLICY =
    "enforceSigningPolicy cannot be disabled: federation trust checks are always enforced";

/**
 * Federation options the schema accepts but EUDIPLO cannot honor: a role
 * other than `leaf` (EUDIPLO issues no subordinate statements) and a disabled
 * signing policy (federation checks are always enforced).
 *
 * @returns the reason, or `undefined` when the options are supported.
 */
export function unsupportedFederationOption(
    federation:
        | { role?: string | null; enforceSigningPolicy?: boolean | null }
        | null
        | undefined,
): string | undefined {
    if (federation?.role != null && federation.role !== "leaf") {
        return UNSUPPORTED_FEDERATION_ROLE;
    }
    if (federation?.enforceSigningPolicy === false) {
        return UNSUPPORTED_FEDERATION_SIGNING_POLICY;
    }
    return undefined;
}

const FederationConfigSchema = z
    .object({
        role: z
            .enum(["trust_anchor", "intermediate", "leaf"])
            .optional()
            .refine((role) => !unsupportedFederationOption({ role }), {
                message: UNSUPPORTED_FEDERATION_ROLE,
            })
            .describe("Federation role for this issuer."),
        mode: z
            .enum(["federation-only", "hybrid"])
            .optional()
            .describe("Federation operation mode."),
        entityId: z
            .string()
            .superRefine((entityId, ctx) => {
                // Empty means "not set", as before.
                const problem =
                    entityId === ""
                        ? undefined
                        : federationEntityIdProblem(entityId, {
                              allowHttp: true,
                          });
                // `continue: false` keeps the pattern below from adding
                // a second, vaguer issue.
                if (problem) {
                    ctx.addIssue({
                        code: "custom",
                        message: problem,
                        continue: false,
                    });
                }
            })
            // Only for the editor JSON schema, which cannot run the check
            // above; never fails where the check passed. The Web Client
            // has a copy (issuance-config-create.component.ts).
            .regex(/^(https?:\/\/[^\s?#]+)?$/)
            .optional()
            .describe(
                "Entity Identifier of the tenant's federation entity, usually {PUBLIC_URL}/issuers/{tenantId}: an https URL with a host and without query or fragment (OpenID Federation 1.0 Section 1.2). http is accepted only when OUTBOUND_URL_ALLOW_HTTP is true.",
            ),
        enforceSigningPolicy: z
            .boolean()
            .optional()
            .refine(
                (enforceSigningPolicy) =>
                    !unsupportedFederationOption({ enforceSigningPolicy }),
                { message: UNSUPPORTED_FEDERATION_SIGNING_POLICY },
            )
            .describe("Enforce strict signing policy checks."),
        cacheTtlSeconds: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe("Cache time-to-live for federation metadata in seconds."),
        trustAnchors: z
            .array(FederationTrustAnchorConfigSchema)
            .describe("Federation trust anchors."),
        entityTypes: z
            .array(z.enum(FEDERATION_ENTITY_TYPES))
            .min(1)
            .optional()
            .describe(
                "Roles the entity configuration publishes metadata for. Defaults to openid_credential_issuer.",
            ),
        authorityHints: z
            .array(HttpsUrlSchema)
            .optional()
            .describe(
                "authority_hints of the entity configuration: the superiors that issue a subordinate statement about this entity. Defaults to the trust anchor entity ids.",
            ),
        entityKeyChainId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Key chain with usage type 'federation' that signs the entity configuration. Without it, a federation key chain of the tenant is used; set it when the tenant has several.",
            ),
        entityConfigurationLifetimeSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(31536000)
            .optional()
            .describe(
                "Lifetime (exp - iat) of the entity configuration in seconds. Defaults to 86400.",
            ),
        trustMarks: z
            .array(
                z
                    .string()
                    .min(1)
                    .refine((jwt) => trustMarkType(jwt) !== undefined, {
                        message:
                            "A trust mark must be a JWT with a trust_mark_type claim",
                    }),
            )
            .optional()
            .describe(
                "Trust mark JWTs issued to this entity, published in the entity configuration.",
            ),
        entityMetadata: FederationEntityMetadataSchema.optional().describe(
            "Informational federation_entity metadata of the entity configuration.",
        ),
        includeTrustChain: z
            .boolean()
            .optional()
            .describe(
                "Add the trust chain of this entity as trust_chain header to federation SD-JWT VCs and OID4VP request objects.",
            ),
    })
    .describe("OpenID Federation configuration.")
    .strict();

const IssuerRegistrationCertificateConfigSchema = z
    .object({
        enabled: z
            .boolean()
            .optional()
            .describe("Enable issuer registration certificate support."),
        jwt: z
            .string()
            .optional()
            .describe(
                "Registration certificate JWT issued by a registrar, advertised in the issuer metadata while it is valid.",
            ),
        privacyPolicy: z
            .string()
            .optional()
            .describe(
                "Privacy policy URI of the issuer. Stored only; EUDIPLO and the EUDI Hub request do not use it.",
            ),
        supportUri: z
            .string()
            .optional()
            .describe(
                "Support URI of the issuer, kept for requesting a new certificate.",
            ),
    })
    .describe("Issuer registration certificate settings.")
    .strict();

const SignedMetadataConfigSchema = z
    .object({
        enabled: z
            .boolean()
            .optional()
            .describe(
                "Whether a request with Accept: application/jwt gets the metadata as a signed JWT. Defaults to true; false serves unsigned JSON only.",
            ),
        keyChainId: z
            .string()
            .min(1)
            .optional()
            .describe(
                'ID of a key chain with usage type "access" and a certificate issued by a CA (not self-signed) that signs the Credential Issuer metadata, instead of the tenant\'s default access key chain. Its certificate chain goes into the x5c header.',
            ),
        lifetimeSeconds: z.coerce
            .number()
            .int()
            .min(60)
            .max(31536000)
            .optional()
            .describe(
                "Lifetime (exp - iat) of the signed metadata in seconds. Defaults to 86400.",
            ),
    })
    .describe(
        "Signed Credential Issuer metadata (OpenID4VCI 1.0 Section 12.2.3). A request with Accept: application/jwt gets the metadata as a JWT; these settings choose the signing key chain and lifetime or turn signing off.",
    )
    .strict();

export const IssuanceConfigSchema = z
    .object({
        batchSize: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe("Optional issuance batch size."),
        dPopRequired: z
            .boolean()
            .optional()
            .describe("Require DPoP proofs for issuance endpoints."),
        walletAttestationRequired: z
            .boolean()
            .optional()
            .describe(
                "Default wallet attestation requirement for managed authorization servers.",
            ),
        walletProviderTrustLists: z
            .array(WalletProviderTrustListRefSchema)
            .optional()
            .describe(
                "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            ),
        walletAttestationStatusCheckMode: z
            .enum(RevocationCheckMode)
            .nullable()
            .optional()
            .describe(
                "Status check mode for key attestations at the credential endpoint, and default for wallet attestations at managed authorization servers: strict, best_effort (default) or disabled.",
            ),
        authorizationServers: z
            .array(ManagedAuthorizationServerSchema)
            .min(1)
            .describe("Configured authorization server entries."),
        federation: FederationConfigSchema.nullable()
            .optional()
            .describe("Optional OpenID Federation settings."),
        registrationCertificate:
            IssuerRegistrationCertificateConfigSchema.nullable()
                .optional()
                .describe("Optional registration certificate settings."),
        display: z
            .array(DisplayInfoSchema)
            .optional()
            .describe("Localized issuer metadata shown to wallets."),
        notificationEndpointEnabled: z
            .boolean()
            .optional()
            .describe(
                "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            ),
        credentialResponseEncryption: z
            .boolean()
            .optional()
            .describe("Enable encrypted credential responses."),
        credentialRequestEncryption: z
            .boolean()
            .optional()
            .describe("Require encrypted credential requests."),
        txCodeMaxAttempts: z.coerce
            .number()
            .int()
            .min(1)
            .nullable()
            .optional()
            .describe(
                "Maximum verification attempts for transaction codes. Null resets to defaults.",
            ),
        offerLifetimeSeconds: z.coerce
            .number()
            .int()
            .min(1)
            .nullable()
            .optional()
            .describe(
                "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            ),
        signedMetadata: SignedMetadataConfigSchema.nullable()
            .optional()
            .describe(
                "Optional settings for signed Credential Issuer metadata. Null or unset: a request with Accept: application/jwt gets the metadata signed with the tenant's default access key chain.",
            ),
        authenticSources: AuthenticSourcesSchema.nullable().optional(),
    })
    .describe("Issuer issuance configuration.")
    .strict();
