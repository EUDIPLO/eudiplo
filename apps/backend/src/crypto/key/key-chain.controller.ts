import {
    BadRequestException,
    Body,
    ConflictException,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseBoolPipe,
    Post,
    Put,
    Query,
    UseFilters,
} from "@nestjs/common";
import {
    ApiBody,
    ApiOperation,
    ApiQuery,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import type * as x509 from "@peculiar/x509";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { Audited, resultField } from "../../audit-log/audited.decorator.js";
import { effectiveRoles, Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import { requireTenantContext } from "../../auth/tenant-context.util.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import {
    InvalidSubjectError,
    parseSubject,
} from "./domain/certificate-subject.js";
import {
    KeyChainInUseError,
    type KeyChainReferenceKind,
    keyChainInUseMessage,
    keyChainReferencesVisibleTo,
} from "./domain/key-chain-reference.js";
import { KeyChainCreateDto } from "./dto/key-chain-create.dto.js";
import { KeyChainCsrResponseDto } from "./dto/key-chain-csr-response.dto.js";
import { KeyChainExportDto } from "./dto/key-chain-export.dto.js";
import { KeyChainIdResponseDto } from "./dto/key-chain-id-response.dto.js";
import { KeyChainImportDto } from "./dto/key-chain-import.dto.js";
import { KeyChainInUseDto } from "./dto/key-chain-in-use.dto.js";
import { KeyChainResponseDto } from "./dto/key-chain-response.dto.js";
import { KeyChainUpdateDto } from "./dto/key-chain-update.dto.js";
import { KmsConfigDto } from "./dto/kms-config.dto.js";
import { KmsProvidersResponseDto } from "./dto/kms-providers-response.dto.js";
import { KmsTenantConfigResponseDto } from "./dto/kms-tenant-config-response.dto.js";
import { ProviderHealthResponseDto } from "./dto/provider-health-response.dto.js";
import { KeyChainService } from "./key-chain.service.js";
import { keyChainExportedEntry } from "./key-chain-export-audit.js";
import { KeyNotAtProviderErrorFilter } from "./key-not-at-provider-error.filter.js";
import { kmsConfigServers } from "./kms/kms-config-servers.js";
import { KmsKeyOwnershipService } from "./kms/kms-key-ownership.service.js";
import { KmsTenantConfigService } from "./kms/kms-tenant-config.service.js";
import { KmsCredentialErrorFilter } from "./kms-credential-error.filter.js";
import { KeyUsageType } from "./types/key-usage-type.js";

/** Roles that read each kind of configuration that can name a key chain. */
const readRoles: Record<KeyChainReferenceKind, Role[]> = {
    KeyChainDefaults: [Role.IssuanceRead, Role.PresentationRead, Role.Keys],
    IssuanceConfig: [Role.IssuanceRead],
    CredentialConfig: [Role.IssuanceRead],
    PresentationConfig: [Role.PresentationRead],
    StatusList: [Role.IssuanceRead],
    TrustList: [Role.IssuanceRead, Role.PresentationRead],
};

const KMS_PROVIDER_IN_USE =
    "Key chains of the tenant use a provider of the stored configuration that holds its own credentials, and the request would remove it or make it one that other tenants use too.";

const KEYS_EXPORT_REQUIRED =
    "The caller lacks the `keys:export` role or a tenant context.";

const KMS_MANAGE_REQUIRED =
    "The caller lacks the `kms:manage` role, which `keys:export` and `tenant:admin` include, or a tenant context.";

/** OpenAPI text for the 409 of {@link KeyNotAtProviderErrorFilter}. */
const KEY_NOT_AT_PROVIDER =
    "The key of the key chain is held in the database, but its KMS provider holds keys outside the database. Nothing is signed and no key is created at the provider.";

/**
 * KeyChainController manages unified key chains.
 *
 * A key chain encapsulates:
 * - An optional root CA key (for internal certificate chains)
 * - An active signing key with its certificate
 * - Rotation policy and the keys rotations replaced
 */
@ApiTags("Key Chain")
@Secured([Role.Keys])
@Controller("key-chain")
@UseFilters(KmsCredentialErrorFilter, KeyNotAtProviderErrorFilter)
export class KeyChainController {
    constructor(
        private readonly keyChainService: KeyChainService,
        private readonly kmsTenantConfigService: KmsTenantConfigService,
        private readonly kmsKeyOwnershipService: KmsKeyOwnershipService,
        private readonly auditLogService: AuditLogService,
    ) {}

    /**
     * Get available KMS providers and their capabilities.
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead, Role.Keys])
    @Get("providers")
    @ApiOperation({ summary: "Get available KMS providers" })
    @ApiResponse({
        status: 200,
        description: "List of available KMS providers with capabilities",
        type: KmsProvidersResponseDto,
    })
    getProviders(
        @Token() token: TokenPayload,
    ): Promise<KmsProvidersResponseDto> {
        return this.keyChainService.getProviders(token.entity!.id);
    }

    /**
     * Liveness/readiness probe for every registered KMS provider.
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead, Role.Keys])
    @Get("providers/health")
    @ApiOperation({ summary: "Health probe for every KMS provider" })
    @ApiResponse({
        status: 200,
        description:
            "Per-provider health result (ok, latencyMs, optional error).",
        type: [ProviderHealthResponseDto],
    })
    getProvidersHealth(
        @Token() token: TokenPayload,
    ): Promise<ProviderHealthResponseDto[]> {
        return this.keyChainService.getProviderHealth(token.entity!.id);
    }

    /**
     * The KMS provider configuration contains provider credentials and
     * decides where keys are held, so it has a role of its own, which
     * includes the key chain management role.
     */
    @Get("providers/config")
    @Secured([Role.Kms])
    @ApiOperation({
        summary: "Get tenant KMS provider configuration",
        description:
            "Returns the tenant's own KMS configuration (`tenantConfig`, null without one) and the effective configuration: the providers of the global `kms.json` assigned to the tenant and the tenant's own, which cannot share an `id`. Credentials are returned as `<redacted>`, a secret reference (`${vault:…}`, `${env:…}`) and a credential that names a secret of the tenant (`{ \"secretRef\": \"<id>\" }`) as stored, and a whole `${ENV_VAR}` in a credential as the reference `${env:ENV_VAR}`; other `${ENV_VAR}` placeholders, which only a file of the tenant's configuration folder can bring in, are returned as stored. Answers 400 with the reason when the tenant's providers do not load, for example because a variable they name is unset or no longer allowed; replace them with `PUT` or remove them with `DELETE`. Requires the `kms:manage` role, which `keys:export` and `tenant:admin` include.",
    })
    @ApiResponse({
        status: 200,
        description: "Tenant and effective KMS configuration.",
        type: KmsTenantConfigResponseDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "The tenant's providers do not load: they name a variable, a file or a server they may not use.",
    })
    @ApiResponse({ status: 403, description: KMS_MANAGE_REQUIRED })
    async getTenantKmsConfig(
        @Token() token: TokenPayload,
    ): Promise<KmsTenantConfigResponseDto> {
        const tenantId = requireTenantContext(token);
        return {
            effectiveConfig:
                await this.kmsTenantConfigService.getEffectiveConfigView(
                    tenantId,
                ),
            tenantConfig:
                await this.kmsTenantConfigService.getTenantConfigView(tenantId),
        };
    }

    @Put("providers/config")
    // The names of the configuration's fields and the servers of its
    // providers only: it can hold credentials.
    @Audited("kms_config_updated", {
        bodyFields: true,
        details: ({ result }) => ({
            servers: kmsConfigServers(
                (result as KmsTenantConfigResponseDto).tenantConfig,
            ),
        }),
    })
    @Secured([Role.Kms])
    @ApiOperation({
        summary: "Create or replace tenant KMS provider configuration",
        description:
            "A credential sent as `<redacted>` keeps the stored value of the provider with the same `id` and `type`; send a new value to replace it. `<redacted>` is rejected with 400 when a setting that decides where the credential is used changes: `vaultUrl` for `vaultToken`, `baseUrl` for `auth.token`, `sad` and `authorizeAuthData[].value`, `auth.tokenUrl`, `baseUrl` and `auth.scope` for `auth.clientSecret`, and `tokenUrl`, `baseUrl` and `scope` for `clientSecret`. `<redacted>` for a credential that is not stored is rejected with 400. A whole `${ENV_VAR}` in a credential is the secret reference `${env:ENV_VAR}` and stored in that form. A `${ENV_VAR}` placeholder outside a credential, or with a default in a credential, is rejected with 400, unless the stored configuration holds the same value in the same field of the provider and the address its credentials are sent to stays the same, and for an OAuth client secret the scope, and never in `defaultProvider` or the `id` of a provider: only the operator writes placeholders, through a `kms.json` of the tenant's configuration folder. A provider that uses the backend's own host or cloud account is rejected with 400: a `pkcs11` provider, an `http` provider with mTLS authentication (`certFile`, `keyFile`, `caFile`), or an `aws-kms` provider without both `accessKeyId` and `secretAccessKey`. Only the global `kms.json`, the operator's KMS catalogue, holds such a provider and assigns it to tenants with `tenants`. A provider of this kind that the stored configuration holds unchanged, from before 11.0, is kept but cannot be used. It can be removed; while key chains of the tenant use it, only once a provider with its `id` in the global `kms.json` lists only this tenant in `tenants` (409 otherwise), which then takes the key chains over. The servers of the providers (`vaultUrl`; `baseUrl` and `auth.tokenUrl` of an `http` provider; `baseUrl` and `tokenUrl` of a `csc` provider) must pass the outbound URL policy of the instance (HTTPS, a public address and, when set, a host of `OUTBOUND_URL_ALLOWED_HOSTS`); another server is rejected with 400. A provider that holds its own credentials and is not a `db` provider cannot be removed, or changed into one that uses a `${ENV_VAR}` placeholder, while key chains of the tenant use it: the request is rejected with 409. `tenants` on a provider is rejected with 400: only the global `kms.json` assigns providers to tenants. A provider whose `id` is that of a provider of the global `kms.json` the tenant can use is rejected with 400, unless the stored configuration already holds a provider with that `id`. A credential that is a secret reference is rejected with 400 unless it is one of the tenant's own references (`EUDIPLO_<TENANT>__…`, `<mount>/eudiplo/<tenant>/`) or a bound grant of the operator's secret policy lets the tenant name it for the server it is sent to. A caller without the `secrets:manage` role, which `tenant:admin` includes, keeps one of the tenant's own references that the stored configuration holds in the same credential of the provider with the same `id` and `type`, while the address its credentials are sent to stays the same, and for an OAuth client secret the scope, but brings in no new one (400): the request chooses the server the value would be sent to, so such a caller names a secret of the tenant instead. A credential can name a secret of the tenant as `{ \"secretRef\": \"<id>\" }`: it is rejected with 400 unless the secret exists, its `uses` list the credential's field and its `destinations` the origin the credential is sent to (or it allows any destination). Such a credential needs no `<redacted>` and may be sent to a new address, which the secret's `destinations` decide. The response is redacted like GET. Requires the `kms:manage` role, which `keys:export` and `tenant:admin` include.",
    })
    @ApiBody({ type: KmsConfigDto })
    @ApiResponse({
        status: 200,
        description: "Updated tenant KMS config.",
        type: KmsTenantConfigResponseDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "The configuration is invalid or holds a setting the API does not accept in a tenant KMS configuration.",
    })
    @ApiResponse({ status: 403, description: KMS_MANAGE_REQUIRED })
    @ApiResponse({ status: 409, description: KMS_PROVIDER_IN_USE })
    async updateTenantKmsConfig(
        @Token() token: TokenPayload,
        @Body() body: KmsConfigDto,
    ): Promise<KmsTenantConfigResponseDto> {
        const tenantId = requireTenantContext(token);
        await this.kmsKeyOwnershipService.replaceTenantFile(
            tenantId,
            body,
            () =>
                this.kmsTenantConfigService.updateTenantConfig(tenantId, body, {
                    // `kms:manage` alone does not decide where a secret
                    // of the tenant's namespace is sent.
                    managesSecrets: effectiveRoles(token.roles).includes(
                        Role.Secrets,
                    ),
                }),
        );

        return {
            effectiveConfig:
                await this.kmsTenantConfigService.getEffectiveConfigView(
                    tenantId,
                ),
            tenantConfig:
                await this.kmsTenantConfigService.getTenantConfigView(tenantId),
        };
    }

    @Delete("providers/config")
    // Recorded also when the tenant had no file: the request still
    // confirms the global configuration applies from now on.
    @Audited("kms_config_reset")
    @Secured([Role.Kms])
    @ApiOperation({
        summary: "Delete tenant KMS provider configuration",
        description:
            "Removes the tenant's own KMS providers; the providers of the global `kms.json` assigned to the tenant apply again. Rejected with 409 while key chains of the tenant use one of these providers that holds its own credentials and is not a `db` provider. Requires the `kms:manage` role, which `keys:export` and `tenant:admin` include.",
    })
    @ApiResponse({
        status: 204,
        description: "Tenant-specific KMS config removed.",
    })
    @ApiResponse({ status: 403, description: KMS_MANAGE_REQUIRED })
    @ApiResponse({ status: 409, description: KMS_PROVIDER_IN_USE })
    @HttpCode(204)
    async deleteTenantKmsConfig(@Token() token: TokenPayload): Promise<void> {
        const tenantId = requireTenantContext(token);
        await this.kmsKeyOwnershipService.replaceTenantFile(
            tenantId,
            null,
            () => this.kmsTenantConfigService.deleteTenantConfig(tenantId),
        );
    }

    /**
     * List user-manageable signing key chains for the tenant.
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead, Role.Keys])
    @Get()
    @ApiOperation({
        summary: "List user-manageable signing key chains for the tenant",
    })
    @ApiResponse({
        status: 200,
        description: "List of key chains",
        type: [KeyChainResponseDto],
    })
    @ApiQuery({
        name: "usageType",
        required: false,
        enum: KeyUsageType,
        description: "Optional usage type filter",
    })
    getAll(
        @Token() token: TokenPayload,
        @Query("usageType") usageType?: KeyUsageType,
    ): Promise<KeyChainResponseDto[]> {
        return this.keyChainService.getAll(token.entity!.id, usageType);
    }

    /**
     * Get a specific key chain by ID.
     */
    @Secured([Role.IssuanceRead, Role.PresentationRead, Role.Keys])
    @Get(":id")
    @ApiOperation({ summary: "Get a key chain by ID" })
    @ApiResponse({
        status: 200,
        description: "The key chain",
        type: KeyChainResponseDto,
    })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    getById(
        @Token() token: TokenPayload,
        @Param("id") id: string,
    ): Promise<KeyChainResponseDto> {
        return this.keyChainService.getById(token.entity!.id, id);
    }

    /**
     * Export a key chain in config-import-compatible format.
     * The response includes private key material, so a database-held key
     * chain is exported only with `KEY_CHAIN_PRIVATE_KEY_EXPORT`; `eudiplo config upgrade`
     * turns a saved export into a configuration document. Because of that it
     * requires the same roles as the configuration export instead of the
     * key chain management roles.
     *
     * Recorded as `key_chain_exported` before the answer leaves, and not
     * through `@Audited`, which answers a request whose entry could not be
     * written: no key is handed out without its record. The `KeyChain`
     * document of the configuration export records the same entry.
     */
    @Get(":id/export")
    @Secured([Role.KeysExport])
    @ApiOperation({
        summary: "Export a key chain as an import request body",
        description:
            "Returns the key chain as the body of `POST /api/key-chain/import` takes it, with the key as `key`. It is the bare form of a `KeyChain` configuration file, which `eudiplo config upgrade` turns into a document with the key as `keySource`; for a file in a config folder, use `GET /api/config-bundles/resources/KeyChain/{id}/document` instead. For keys held in the database (`db` provider) the response includes the private key, and only when the operator set `KEY_CHAIN_PRIVATE_KEY_EXPORT=true`; without it, which is the default, the export is refused with 403. For external KMS providers only the public key is returned because the private key never leaves the KMS. As in every configuration file, a `${` in a stored value is written as `$${`, which a config import reads as `${` and `POST /api/key-chain/import` stores as sent. Every export is recorded in the audit log as `key_chain_exported`, with whether it included the private key, before it is answered. Requires the `keys:export` role.",
    })
    @ApiResponse({
        status: 200,
        description: "Key chain export data",
        type: KeyChainExportDto,
    })
    @ApiResponse({
        status: 403,
        description: `${KEYS_EXPORT_REQUIRED} Also returned for a key chain held in the database while \`KEY_CHAIN_PRIVATE_KEY_EXPORT\` is not set.`,
    })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    async export(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @AuditMeta() requestMeta?: AuditLogRequestMeta,
    ): Promise<KeyChainExportDto> {
        const tenantId = requireTenantContext(token);
        const exported = await this.keyChainService.export(tenantId, id);
        await this.auditLogService.record(
            keyChainExportedEntry({
                tenantId,
                actor: resolveAuditActor(token),
                // As stored, not as the export escapes it.
                id,
                privateKey: exported.key.d !== undefined,
                requestMeta,
            }),
        );
        return exported;
    }

    /**
     * Create a certificate signing request for the active key, so a CA
     * outside EUDIPLO can issue its certificate while the key stays in
     * EUDIPLO. Signing a request changes nothing, so it is a GET.
     */
    @Get(":id/csr")
    @ApiOperation({
        summary: "Create a certificate signing request for the active key",
        description:
            "Returns a PKCS#10 certificate signing request (CSR) for the active key of the key chain, signed by that key in its KMS. Hand it to an external CA and store the issued certificate with `PUT /api/key-chain/{id}` in `activeCertificate`. The key does not leave EUDIPLO. Each call signs a new request; a rotation replaces the key, and a CSR from before it no longer fits.",
    })
    @ApiQuery({
        name: "subject",
        required: false,
        description:
            "Subject distinguished name of the request, at most 1024 characters. Attributes are encoded in the order written, so write them in certificate order, country first. Defaults to `CN=<key chain id>`.",
        example: "C=DE, O=Example Org, CN=Example Verifier",
    })
    @ApiResponse({
        status: 200,
        description: "The certificate signing request",
        type: KeyChainCsrResponseDto,
    })
    @ApiResponse({
        status: 400,
        description: "The subject is not a distinguished name",
    })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    @ApiResponse({ status: 409, description: KEY_NOT_AT_PROVIDER })
    async createCsr(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @Query("subject") subject?: string,
    ): Promise<KeyChainCsrResponseDto> {
        let name: x509.Name | undefined;
        try {
            name = parseSubject(subject);
        } catch (error) {
            if (error instanceof InvalidSubjectError) {
                throw new BadRequestException(error.message);
            }
            throw error;
        }
        const csr = await this.keyChainService.createCertificateSigningRequest(
            token.entity!.id,
            id,
            name,
        );
        return { csr };
    }

    /**
     * Create a new key chain.
     */
    @Post()
    @Audited("key_chain_created", {
        objectId: resultField("id"),
        bodyFields: true,
    })
    @ApiOperation({ summary: "Create a new key chain" })
    @ApiResponse({
        status: 201,
        description: "Key chain created successfully",
        type: KeyChainIdResponseDto,
    })
    @ApiResponse({
        status: 409,
        description:
            "The KMS provider has one key for all of its key chains (`csc`) and a key chain of another tenant already uses it.",
    })
    async create(
        @Token() token: TokenPayload,
        @Body() body: KeyChainCreateDto,
    ): Promise<KeyChainIdResponseDto> {
        const id = await this.keyChainService.create(token.entity!.id, body);
        return { id };
    }

    /**
     * Import an existing key chain with provided key material and optional certificate.
     */
    @Post("import")
    @Audited("key_chain_imported", {
        objectId: resultField("id"),
        bodyFields: true,
    })
    @ApiOperation({
        summary: "Import an existing key chain",
        description:
            "On a KMS provider that the tenant shares with other tenants, such as a provider of the global `kms.json`, the key is stored under the name `<key chain id>-import-<random>`, not under the `kid` of the imported key. A standalone key chain then publishes that name as its `kid`.",
    })
    @ApiResponse({
        status: 201,
        description: "Key chain imported successfully",
        type: KeyChainIdResponseDto,
    })
    @ApiResponse({
        status: 400,
        description:
            "The key material is invalid, or its algorithm is not one the KMS provider offers.",
    })
    @ApiResponse({
        status: 409,
        description:
            "The id belongs to a key chain that EUDIPLO manages itself, such as the tenant's encryption key chain. Or another configuration change of the tenant is running or needs recovery (`CONFIG_WRITER_ACTIVE`).",
    })
    async import(
        @Token() token: TokenPayload,
        @Body() body: KeyChainImportDto,
    ): Promise<KeyChainIdResponseDto> {
        const id = await this.keyChainService.importKeyChain(
            token.entity!.id,
            body,
        );
        return { id };
    }

    /**
     * Update a key chain.
     */
    @Put(":id")
    @Audited("key_chain_updated", { bodyFields: true })
    @ApiOperation({ summary: "Update key chain metadata and rotation policy" })
    @ApiResponse({ status: 204, description: "Key chain updated successfully" })
    @ApiResponse({
        status: 400,
        description:
            "Invalid request, for example rotation enabled while neither the request nor the key chain has intervalDays, or an activeCertificate whose first certificate is not issued for the active key",
    })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    @HttpCode(204)
    async update(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @Body() body: KeyChainUpdateDto,
    ): Promise<void> {
        await this.keyChainService.update(token.entity!.id, id, body);
    }

    /**
     * Delete a key chain that no configuration of the tenant names.
     */
    @Delete(":id")
    @Audited("key_chain_deleted")
    @ApiOperation({
        summary: "Delete a key chain",
        description:
            "Refused while the tenant's key chain defaults, the issuance configuration, a credential config, a presentation config, a status list or a trust list of the tenant names the key chain. A configuration that names no key chain and uses the tenant's default one does not count; a trust list stores the key chain that signs it, also one picked by default.",
    })
    @ApiResponse({ status: 204, description: "Key chain deleted successfully" })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    @ApiResponse({
        status: 409,
        type: KeyChainInUseDto,
        description:
            "Configurations of the tenant still name the key chain; the response names those the caller may read and counts the others",
    })
    @HttpCode(204)
    async delete(
        @Token() token: TokenPayload,
        @Param("id") id: string,
    ): Promise<void> {
        try {
            await this.keyChainService.deleteUnreferenced(token.entity!.id, id);
        } catch (error) {
            if (error instanceof KeyChainInUseError) {
                // Configurations the caller may not read are only counted.
                const references = keyChainReferencesVisibleTo(
                    error.references,
                    (kind) =>
                        readRoles[kind].some((role) =>
                            token.roles?.includes(role),
                        ),
                );
                throw new ConflictException({
                    errorCode: "KEY_CHAIN_IN_USE",
                    message: keyChainInUseMessage(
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

    /**
     * Manually trigger key rotation for a key chain.
     */
    @Post(":id/rotate")
    @Audited("key_chain_rotated", {
        details: ({ query }) => ({
            withdrawReplacedKey: query.withdrawReplacedKey === "true",
        }),
    })
    @ApiOperation({
        summary: "Rotate the signing key in a key chain",
        description:
            "The replaced key stays published until its certificate chain expires, so that what it signed keeps verifying. Pass `withdrawReplacedKey=true` when the key may have leaked: it is then no longer published, and credentials it signed stop verifying for verifiers that look the key up.",
    })
    @ApiQuery({
        name: "withdrawReplacedKey",
        required: false,
        type: Boolean,
        description:
            "Stop publishing the replaced key at once instead of keeping it until its certificate chain expires.",
    })
    @ApiResponse({ status: 204, description: "Key chain rotated successfully" })
    @ApiResponse({ status: 404, description: "Key chain not found" })
    @ApiResponse({ status: 409, description: KEY_NOT_AT_PROVIDER })
    @HttpCode(204)
    async rotate(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @Query("withdrawReplacedKey", new ParseBoolPipe({ optional: true }))
        withdrawReplacedKey?: boolean,
    ): Promise<void> {
        await this.keyChainService.rotate(token.entity!.id, id, {
            withdrawReplacedKey,
        });
    }

    /**
     * Stop publishing a retired key before its certificate chain expires.
     */
    @Delete(":id/retired-keys/:kid")
    @Audited("key_chain_retired_key_withdrawn", {
        details: ({ params }) => ({ kid: params.kid }),
    })
    @ApiOperation({
        summary: "Withdraw a retired key of a key chain",
        description:
            "Stops publishing a key that a rotation replaced, for example after a suspected leak. Credentials the key signed stop verifying for verifiers that look the key up. Trust lists that already list its certificate keep it until they are updated.",
    })
    @ApiResponse({ status: 204, description: "Retired key withdrawn" })
    @ApiResponse({
        status: 404,
        description: "Key chain or retired key not found",
    })
    @HttpCode(204)
    async withdrawRetiredKey(
        @Token() token: TokenPayload,
        @Param("id") id: string,
        @Param("kid") kid: string,
    ): Promise<void> {
        await this.keyChainService.withdrawRetiredKey(
            token.entity!.id,
            id,
            kid,
        );
    }
}
