import { createVerify, X509Certificate } from "node:crypto";
import {
    BadRequestException,
    HttpException,
    Injectable,
    Logger,
} from "@nestjs/common";
import * as eudiAttestationSchema from "@owf/eudi-attestation-schema";
import {
    type AttestationFormat,
    AttestationFormatValues,
} from "@owf/eudi-attestation-schema";
import { base64url, decodeJwt, decodeProtectedHeader } from "jose";
import {
    assertWithinSchemaLimits,
    MAX_SCHEMA_BYTES,
    MAX_TYPE_METADATA_EXTENDS,
} from "../domain/referenced-schema-limits.js";
import {
    type CredentialIssuerMetadata,
    CredentialIssuerMetadataSchema,
} from "../schemas/credential-issuer-metadata.schema.js";
import { MetadataFetchService } from "./metadata-fetch.service.js";

type BuildDcqlFromSchemaMetaResult = {
    credentials: Array<Record<string, unknown>>;
};

type ResolvedSchemaMetadataPayload = {
    id: string;
    version?: string;
    name?: string;
    description?: string;
    category?: string;
    tags?: string[];
    supportedFormats: string[];
    schemaURIs: Array<{
        formatIdentifier?: string;
        format?: string;
        uri?: string;
    }>;
    trustedAuthorities: Array<{
        frameworkType?: string;
        value?: string;
        isLoTE?: boolean;
    }>;
    resolvedReferences: Array<{
        format: string;
        uri: string;
        integrity?: string;
        meta?: Record<string, unknown>;
        parsedSchema?: Record<string, unknown>;
    }>;
    dcqlQuery: BuildDcqlFromSchemaMetaResult;
};

type ResolvedSchemaMetadata = {
    signedJwt: string;
    schema: ResolvedSchemaMetadataPayload;
};

type SchemaMetadataVerifier = (
    data: string,
    signature: string,
) => Promise<boolean>;

type SchemaMetaPayload = {
    id?: string;
    version?: string;
    schemaURIs: Array<{ formatIdentifier?: string; uri: string }>;
    trustedAuthorities?: Array<{
        frameworkType?: string;
        value?: string;
        isLOTE?: boolean;
    }>;
};

type ResolvedSchemaReference = {
    format: string;
    uri: string;
    integrity?: string;
    meta?: unknown;
    parsedSchema?: Record<string, unknown>;
};

type VerifiedSchemaMeta = {
    verified: { payload: SchemaMetaPayload };
    resolvedReferences: ResolvedSchemaReference[];
    dcql: BuildDcqlFromSchemaMetaResult;
};

/** Limits of the JWT itself; a catalog entry has one schema per format. */
const MAX_SCHEMA_METADATA_JWT_LENGTH = 256 * 1024;
const MAX_SCHEMA_URIS = 16;

/**
 * The installed `@owf/eudi-attestation-schema` either offers the combined
 * `verifyResolveAndBuildDcql` or the three individual steps.
 */
type SchemaMetaSdkCompat = {
    verifyResolveAndBuildDcql?: (options: {
        jws: string;
        verifier: SchemaMetadataVerifier;
        selectedFormats: AttestationFormat[];
        resolve: (uri: string) => Promise<{ content: string | object }>;
        verifyIntegrity?: boolean;
        maxExtendsDepth?: number;
        includeTrustedAuthorities?: boolean;
    }) => Promise<VerifiedSchemaMeta>;
    verifySchemaMeta?: (options: {
        jws: string;
        verifier: SchemaMetadataVerifier;
    }) => Promise<{ payload: SchemaMetaPayload }>;
    resolveSchemaReferences?: (options: {
        schemaMeta: unknown;
        selectedFormats: AttestationFormat[];
        resolve: (uri: string) => Promise<{ content: string | object }>;
        maxExtendsDepth?: number;
    }) => Promise<ResolvedSchemaReference[]>;
    buildDcqlFromSchemaMeta?: (options: {
        schemaMeta: unknown;
        selectedFormats: AttestationFormat[];
        resolvedReferences?: ResolvedSchemaReference[];
        includeTrustedAuthorities?: boolean;
    }) => BuildDcqlFromSchemaMetaResult;
};

/**
 * Resolves external issuer and schema metadata for building presentation
 * configurations in the management UI. All outbound requests go through
 * {@link MetadataFetchService}, which enforces the SSRF policy.
 */
@Injectable()
export class MetadataImportService {
    private readonly logger = new Logger(MetadataImportService.name);

    constructor(private readonly metadataFetchService: MetadataFetchService) {}

    /**
     * Resolve OID4VCI credential issuer metadata server-side.
     * This is used by the web client to avoid browser CORS restrictions.
     * Only the known members are returned, and only when the document names
     * the requested issuer, so the route does not read other JSON resources.
     */
    async resolveCredentialIssuerMetadata(
        issuerUrl: string,
    ): Promise<CredentialIssuerMetadata> {
        const metadataUrl =
            this.metadataFetchService.buildCredentialIssuerMetadataUrl(
                issuerUrl,
            );
        const result = CredentialIssuerMetadataSchema.safeParse(
            await this.metadataFetchService.fetch(metadataUrl),
        );

        if (!result.success) {
            const members = result.error.issues.map(({ path }) =>
                path.length ? path.join(".") : "document",
            );
            this.logger.warn(
                `Metadata from ${metadataUrl} is no credential issuer metadata, invalid: ${JSON.stringify(members).slice(0, 500)}`,
            );
            throw new BadRequestException(
                "The response is not valid credential issuer metadata",
            );
        }

        const { credential_issuer: credentialIssuer } = result.data;
        if (
            !this.metadataFetchService.isRequestedIssuer(
                issuerUrl,
                credentialIssuer,
            )
        ) {
            this.logger.warn(
                `Metadata from ${metadataUrl} names another credential_issuer: ${JSON.stringify(credentialIssuer).slice(0, 500)}`,
            );
            throw new BadRequestException(
                "The credential_issuer of the metadata is not the requested issuer. Enter the URL the issuer publishes as its credential_issuer.",
            );
        }

        return result.data;
    }

    /**
     * Resolve schema metadata from a URL and verify its signed JWT.
     * Returns normalized fields that can be used to build a DCQL query.
     */
    async resolveSchemaMetadata(
        schemaMetadataUrl: string,
    ): Promise<ResolvedSchemaMetadata> {
        const response =
            await this.metadataFetchService.fetch(schemaMetadataUrl);

        if (!response || typeof response !== "object") {
            throw new BadRequestException(
                "The schema metadata response is invalid",
            );
        }

        const signedJwt =
            typeof (response as { signedJwt?: unknown }).signedJwt === "string"
                ? (response as { signedJwt: string }).signedJwt
                : undefined;

        if (!signedJwt) {
            throw new BadRequestException(
                "Schema metadata response does not contain a signedJwt field",
            );
        }

        const responseMetadata = response as {
            name?: unknown;
            description?: unknown;
            category?: unknown;
            tags?: unknown;
        };

        return this.verifyAndResolve(signedJwt, {
            name:
                typeof responseMetadata.name === "string"
                    ? responseMetadata.name
                    : undefined,
            description:
                typeof responseMetadata.description === "string"
                    ? responseMetadata.description
                    : undefined,
            category:
                typeof responseMetadata.category === "string"
                    ? responseMetadata.category
                    : undefined,
            tags: Array.isArray(responseMetadata.tags)
                ? responseMetadata.tags.filter(
                      (tag): tag is string => typeof tag === "string",
                  )
                : undefined,
        });
    }

    /**
     * Resolve a signed schema metadata JWT directly (e.g. a catalog entry).
     */
    async resolveSchemaMetadataJwt(
        signedJwt: string,
    ): Promise<ResolvedSchemaMetadata> {
        if (!signedJwt || typeof signedJwt !== "string") {
            throw new BadRequestException(
                "signedJwt must be a non-empty string",
            );
        }

        return this.verifyAndResolve(signedJwt, {});
    }

    /**
     * Verify the schema metadata JWT against its x5c leaf certificate, resolve
     * the referenced schemas and build the DCQL query.
     */
    private async verifyAndResolve(
        signedJwt: string,
        descriptiveFields: Pick<
            ResolvedSchemaMetadataPayload,
            "name" | "description" | "category" | "tags"
        >,
    ): Promise<ResolvedSchemaMetadata> {
        if (signedJwt.length > MAX_SCHEMA_METADATA_JWT_LENGTH) {
            throw new BadRequestException("Schema metadata JWT is too large");
        }
        const allFormats = deriveSchemaMetadataFormatsFromJwt(signedJwt);

        if (allFormats.length === 0) {
            throw new BadRequestException(
                "Schema metadata JWT payload does not contain any supported formats",
            );
        }

        const verifier = buildSchemaMetadataVerifier(signedJwt);
        // The SDK checks the digest the JWT names over the body as sent, so it
        // must not be parsed here.
        const resolve = async (uri: string) => ({
            content: assertWithinSchemaLimits(
                await this.metadataFetchService.fetchText(
                    uri,
                    MAX_SCHEMA_BYTES,
                ),
            ),
        });
        const resolved = await this.verifyAndBuildDcql(
            signedJwt,
            verifier,
            allFormats,
            resolve,
        );

        const payload = resolved.verified.payload;
        const id = typeof payload.id === "string" ? payload.id : undefined;
        if (!id) {
            throw new BadRequestException(
                "Schema metadata JWT payload is missing a valid id",
            );
        }

        return {
            signedJwt,
            schema: {
                id,
                version: payload.version,
                ...descriptiveFields,
                supportedFormats: allFormats,
                schemaURIs: payload.schemaURIs.map((entry) => ({
                    formatIdentifier: entry.formatIdentifier,
                    uri: entry.uri,
                })),
                trustedAuthorities:
                    payload.trustedAuthorities?.map((authority) => ({
                        frameworkType: authority.frameworkType,
                        value: authority.value,
                        isLoTE: authority.isLOTE,
                    })) ?? [],
                resolvedReferences: resolved.resolvedReferences.map((ref) => ({
                    format: ref.format,
                    uri: ref.uri,
                    integrity: ref.integrity,
                    meta:
                        ref.meta && typeof ref.meta === "object"
                            ? (ref.meta as Record<string, unknown>)
                            : undefined,
                    parsedSchema: ref.parsedSchema,
                })),
                dcqlQuery: resolved.dcql,
            },
        };
    }

    /**
     * Runs the SDK, whose errors quote the referenced documents: they are
     * logged, and the caller only learns that the metadata is invalid.
     */
    private async verifyAndBuildDcql(
        signedJwt: string,
        verifier: SchemaMetadataVerifier,
        selectedFormats: AttestationFormat[],
        resolve: (uri: string) => Promise<{ content: string | object }>,
    ): Promise<VerifiedSchemaMeta> {
        const schemaMetaSdk =
            eudiAttestationSchema as unknown as SchemaMetaSdkCompat;
        try {
            return typeof schemaMetaSdk.verifyResolveAndBuildDcql === "function"
                ? await schemaMetaSdk.verifyResolveAndBuildDcql({
                      jws: signedJwt,
                      verifier,
                      selectedFormats,
                      resolve,
                      maxExtendsDepth: MAX_TYPE_METADATA_EXTENDS,
                      includeTrustedAuthorities: true,
                  })
                : await verifyResolveAndBuildDcqlInSteps(
                      schemaMetaSdk,
                      signedJwt,
                      verifier,
                      selectedFormats,
                      resolve,
                  );
        } catch (error) {
            // Only of the fallback: the SDK wraps what `resolve` throws.
            if (error instanceof HttpException) throw error;
            this.logger.warn(
                `Schema metadata is refused: ${JSON.stringify(error instanceof Error ? error.message : "unknown error").slice(0, 1000)}`,
            );
            throw new BadRequestException(
                "The schema metadata JWT is invalid, or a schema it references could not be loaded or is invalid. The server log has the reason.",
            );
        }
    }
}

async function verifyResolveAndBuildDcqlInSteps(
    schemaMetaSdk: SchemaMetaSdkCompat,
    signedJwt: string,
    verifier: SchemaMetadataVerifier,
    selectedFormats: AttestationFormat[],
    resolve: (uri: string) => Promise<{ content: string | object }>,
): Promise<VerifiedSchemaMeta> {
    if (
        typeof schemaMetaSdk.verifySchemaMeta !== "function" ||
        typeof schemaMetaSdk.resolveSchemaReferences !== "function" ||
        typeof schemaMetaSdk.buildDcqlFromSchemaMeta !== "function"
    ) {
        throw new BadRequestException(
            "Installed @owf/eudi-attestation-schema version does not support schema metadata resolution APIs",
        );
    }

    const verified = await schemaMetaSdk.verifySchemaMeta({
        jws: signedJwt,
        verifier,
    });
    const resolvedReferences = await schemaMetaSdk.resolveSchemaReferences({
        schemaMeta: verified.payload,
        selectedFormats,
        resolve,
        maxExtendsDepth: MAX_TYPE_METADATA_EXTENDS,
    });
    const dcql = schemaMetaSdk.buildDcqlFromSchemaMeta({
        schemaMeta: verified.payload,
        selectedFormats,
        resolvedReferences,
        includeTrustedAuthorities: true,
    });

    return { verified, resolvedReferences, dcql };
}

/**
 * The formats the JWT names that the SDK knows. Each becomes one credential of
 * the query, so names it does not know are left out.
 */
function deriveSchemaMetadataFormatsFromJwt(
    signedJwt: string,
): AttestationFormat[] {
    let payload: Record<string, unknown>;

    try {
        payload = decodeJwt(signedJwt) as Record<string, unknown>;
    } catch {
        throw new BadRequestException(
            "signedJwt in schema metadata response is not a valid JWT",
        );
    }

    const { supportedFormats, schemaURIs } = payload;
    if (Array.isArray(schemaURIs) && schemaURIs.length > MAX_SCHEMA_URIS) {
        throw new BadRequestException(
            `Schema metadata JWT references more than ${MAX_SCHEMA_URIS} schemas`,
        );
    }

    const named = new Set<unknown>([
        ...(Array.isArray(supportedFormats) ? supportedFormats : []),
        ...(Array.isArray(schemaURIs) ? schemaURIs : []).map(
            (entry) => entry?.formatIdentifier ?? entry?.format,
        ),
    ]);
    return AttestationFormatValues.filter((format) => named.has(format));
}

function buildSchemaMetadataVerifier(
    signedJwt: string,
): SchemaMetadataVerifier {
    const header = decodeProtectedHeader(signedJwt);
    const x5c = Array.isArray(header.x5c)
        ? header.x5c.filter((cert): cert is string => typeof cert === "string")
        : [];

    if (x5c.length === 0) {
        throw new BadRequestException(
            "Schema metadata JWT does not contain x5c certificate chain in header",
        );
    }

    const leafCert = new X509Certificate(Buffer.from(x5c[0], "base64"));
    const key = leafCert.publicKey;
    const alg = typeof header.alg === "string" ? header.alg : "ES256";

    return async (data: string, signature: string) => {
        try {
            const verifier = createVerify("SHA256");
            verifier.update(data);
            verifier.end();

            const signatureBytes = Buffer.from(base64url.decode(signature));
            if (alg.startsWith("ES")) {
                return verifier.verify(
                    { key, dsaEncoding: "ieee-p1363" },
                    signatureBytes,
                );
            }

            return verifier.verify(key, signatureBytes);
        } catch {
            return false;
        }
    };
}
