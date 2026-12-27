import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import * as bcrypt from "bcrypt";
import { IsNull, Not, Repository } from "typeorm";
import { ConfigImportService } from "../../../platform/config-import/config-import.service.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../../../platform/secrets/domain/secret-errors.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../../../platform/secrets/domain/secret-field-value.js";
import type { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import type { SecretUsage } from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type { SecretUser } from "../../../platform/secrets/tenant-secrets/domain/secret-user.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "../../../platform/secrets/tenant-secrets/domain/tenant-secret.js";
import { assertSecretFieldValueAllowed } from "../../../platform/secrets/tenant-secrets/secret-field-request.js";
import { Role } from "../../roles/role.enum.js";
import { assertMayGrantRoles } from "../../roles/role-grants.js";
import { ClientsProvider } from "../client.provider.js";
import { nextTokensValidAfter } from "../domain/client-credentials.js";
import {
    type ClientData,
    ClientIdTaken,
    ClientSecretNamed,
    type CreatedClient,
    TenantSecretsUnavailable,
} from "../domain/client-data.js";
import { clientSecretUse } from "../domain/client-secret-use.js";
import { ClientEntity } from "../entities/client.entity.js";
import type { CreateClient, UpdateClient } from "../schemas/client.schema.js";
import { CreateClientSchema } from "../schemas/client.schema.js";

const BCRYPT_ROUNDS = 10;

/** A named secret the client may not use (any more), or that has no value. */
function isRefusedSecret(error: unknown): boolean {
    return (
        error instanceof TenantSecretUnknown ||
        error instanceof TenantSecretRefused ||
        error instanceof SecretMissingError ||
        error instanceof SecretReferenceRefusedError ||
        error instanceof SecretReferenceInvalidError
    );
}

/** The stored secret of a client: a hash, or the ID of a secret of the tenant. */
type StoredSecret = Pick<ClientEntity, "secret" | "secretRef">;

@Injectable()
export class InternalClientsProvider
    extends ClientsProvider
    implements OnApplicationBootstrap
{
    private readonly logger = new Logger(InternalClientsProvider.name);

    constructor(
        private readonly configService: ConfigService,
        @InjectRepository(ClientEntity)
        private readonly repo: Repository<ClientEntity>,
        private readonly configImportService: ConfigImportService,
        // Specs may pass neither: a client that names a secret is then
        // refused, and no secret counts as used by a client.
        private readonly secretValues?: SecretFieldValues,
        secretUsage?: SecretUsage,
    ) {
        super();
        secretUsage?.register((tenantId, secretId) =>
            this.clientsNaming(tenantId, secretId),
        );
        // A replaced secret ends the tokens of the clients whose secret it
        // is, as a rotation does.
        secretUsage?.onReplaced(async (tenantId, secretId) => {
            await this.repo.update(
                { tenantId, secretRef: secretId },
                { tokensValidAfter: new Date() },
            );
        });
        secretUsage?.registerChangeGuard((tenantId, secretId, callerRoles) =>
            this.assertMayChangeSecretOfClients(
                tenantId,
                secretId,
                callerRoles,
            ),
        );
    }

    /**
     * Whoever sets the value of a secret that is a client's secret can sign
     * in as that client: changing it needs what creating such a client
     * needs, the right to grant each of its roles.
     *
     * @throws ForbiddenException naming the roles the caller may not grant
     */
    private async assertMayChangeSecretOfClients(
        tenantId: string,
        secretId: string,
        callerRoles: readonly string[],
    ): Promise<void> {
        const clients = await this.repo.find({
            select: { clientId: true, roles: true },
            where: { tenant: { id: tenantId }, secretRef: secretId },
        });
        assertMayGrantRoles(callerRoles, [
            ...new Set(clients.flatMap((client) => client.roles)),
        ]);
    }

    /** The clients of the tenant whose secret is the secret, for its `usedBy`. */
    private async clientsNaming(
        tenantId: string,
        secretId: string,
    ): Promise<SecretUser[]> {
        const clients = await this.repo.find({
            select: { clientId: true },
            where: { tenant: { id: tenantId }, secretRef: secretId },
        });
        return clients.map((client) => ({
            kind: "Client" as const,
            id: client.clientId,
            description: `client '${client.clientId}'`,
        }));
    }

    async onApplicationBootstrap() {
        // Add the root admin user (tenant-less, for managing tenants)
        const clientId = this.configService.getOrThrow("AUTH_CLIENT_ID");
        const clientSecret =
            this.configService.getOrThrow("AUTH_CLIENT_SECRET");

        // Check if admin client already exists (no tenant association)
        const existingAdmin = await this.repo.findOne({
            where: { clientId, tenantId: IsNull() },
        });

        if (!existingAdmin) {
            // Hash the root client secret before storing
            const hashedSecret = await bcrypt.hash(clientSecret, BCRYPT_ROUNDS);
            await this.repo.save({
                clientId,
                secret: hashedSecret,
                tokensValidAfter: nextTokensValidAfter(null, false),
                description: "Admin client for tenant management",
                roles: [Role.Tenants],
                // No tenant - this is the bootstrap admin
            });
        }
        await this.warnAboutOtherRootClients(clientId);
    }

    /**
     * A changed `AUTH_CLIENT_ID` adds a root client and leaves the earlier one,
     * with its secret. It may be there on purpose, so it stays usable.
     */
    private async warnAboutOtherRootClients(clientId: string): Promise<void> {
        const others = (
            await this.repo.find({
                select: { clientId: true, roles: true },
                where: { tenantId: IsNull(), clientId: Not(clientId) },
                order: { clientId: "ASC" },
            })
        ).filter((client) => client.roles.includes(Role.Tenants));
        if (others.length === 0) return;
        this.logger.warn(
            `Besides AUTH_CLIENT_ID '${clientId}', these clients without a tenant have ${Role.Tenants} and can sign in with their own secret: ${others
                .map((client) => `'${client.clientId}'`)
                .join(
                    ", ",
                )}. An earlier AUTH_CLIENT_ID stays valid. To disable one, rotate its secret with POST /api/client/<client-id>/rotate-secret and discard the new secret.`,
        );
    }

    async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<ClientEntity>(
            tenantId,
            {
                subfolder: "clients",
                fileExtension: ".json",
                validationSchema: CreateClientSchema,
                resourceType: "client config",
                loadData: (filePath) => {
                    const payload = JSON.parse(readFileSync(filePath, "utf8"));
                    return payload as ClientEntity;
                },
                checkExists: async (tenantId, data) => {
                    return this.getClient(tenantId, (data as any).clientId)
                        .then(() => true)
                        .catch(() => false);
                },
                // processItem replaces an existing client itself, as it needs
                // the stored client to keep its tokens valid.
                processItem: async (tenantId, data, file) => {
                    const clientId = (data as any).clientId;
                    const previous = await this.clientOfTenant(
                        tenantId,
                        clientId,
                    );
                    const credentials = await this.storedCredentials(
                        tenantId,
                        previous,
                        (data as any).secret ?? randomBytes(32).toString("hex"),
                    );
                    if (previous) {
                        await this.repo.delete({
                            clientId,
                            tenant: { id: tenantId },
                        });
                    }
                    await this.repo.save({
                        ...(data as any),
                        ...credentials,
                        tenant: { id: tenantId },
                    });
                },
            },
        );
    }

    getClients(tenantId: string): Promise<ClientData[]> {
        return this.repo
            .find({ where: { tenant: { id: tenantId } } })
            .then((list) =>
                list.map((client) => this.toClientData(client, tenantId)),
            );
    }

    getClient(tenantId: string, clientId: string): Promise<ClientData> {
        return this.repo
            .findOneByOrFail({ clientId, tenant: { id: tenantId } })
            .then((client) => this.toClientData(client, tenantId));
    }

    async getClientRoles(
        tenantId: string,
        clientId: string,
    ): Promise<string[] | undefined> {
        const client = await this.repo.findOneBy({
            clientId,
            tenant: { id: tenantId },
        });
        return client?.roles;
    }

    getReplacedClientRoles(
        tenantId: string,
        clientId: string,
    ): Promise<string[] | undefined> {
        // `addClient` replaces a stored client of the tenant. The client API
        // refuses such IDs and bundle plans update them instead, so this only
        // matters for a caller that skips those checks.
        return this.getClientRoles(tenantId, clientId);
    }

    /**
     * Get a client by its clientId only (without tenant context).
     * Used for JWT validation to fetch client restrictions.
     */
    async getClientById(clientId: string): Promise<ClientData | null> {
        const client = await this.repo.findOne({ where: { clientId } });
        return client ? this.toCredentialData(client) : null;
    }

    async addClient(
        tenantId: string,
        dto: CreateClient,
    ): Promise<CreatedClient> {
        const { secret = randomBytes(32).toString("hex"), ...fields } = dto;
        const existing = await this.clientOfTenant(tenantId, dto.clientId);
        const entity = await this.repo.save({
            ...fields,
            ...(await this.storedCredentials(tenantId, existing, secret)),
            tenant: { id: tenantId },
        });
        return {
            clientId: entity.clientId,
            description: entity.description,
            tenantId,
            roles: entity.roles,
            // Return the plain secret only during creation (one-time view);
            // a named secret is the tenant's, which shows only its ID.
            ...(isSecretRef(secret) ? { secret } : { clientSecret: secret }),
        };
    }

    /**
     * The stored client with this ID, or null when there is none. Client IDs
     * are unique across tenants, and `save` would move a client of another
     * tenant, or the root client: that ID is refused.
     */
    private async clientOfTenant(
        tenantId: string,
        clientId: string,
    ): Promise<ClientEntity | null> {
        const client = await this.repo.findOneBy({ clientId });
        if (client && client.tenantId !== tenantId) {
            throw new ClientIdTaken(clientId);
        }
        return client;
    }

    /** Client data with the instant its tokens must name. */
    private toCredentialData(client: ClientEntity): ClientData {
        return {
            ...this.toClientData(client),
            tokensValidAfter: client.tokensValidAfter ?? null,
        };
    }

    /**
     * The stored secret and `tokensValidAfter` for a client of the tenant
     * that gets `secret`, replacing `previous` (null for a new client): the
     * hash of a value, or the ID of a secret of the tenant, which must be
     * one the client may name (`Client:secret` in its `uses`, any
     * destination).
     *
     * @throws BadRequestException for a secret the client may not name
     */
    private async storedCredentials(
        tenantId: string,
        previous: ClientEntity | null,
        secret: SecretFieldValue,
    ): Promise<StoredSecret & Pick<ClientEntity, "tokensValidAfter">> {
        return {
            ...(await this.storedSecret(tenantId, secret)),
            tokensValidAfter: nextTokensValidAfter(
                previous,
                await InternalClientsProvider.hasSecret(previous, secret),
            ),
        };
    }

    private async storedSecret(
        tenantId: string,
        secret: SecretFieldValue,
    ): Promise<StoredSecret> {
        if (!isSecretRef(secret))
            return {
                secret: await bcrypt.hash(secret, BCRYPT_ROUNDS),
                secretRef: null,
            };
        if (!this.secretValues) throw new TenantSecretsUnavailable();
        await assertSecretFieldValueAllowed(
            this.secretValues,
            secret,
            clientSecretUse(tenantId),
            "secret",
        );
        return { secret: null, secretRef: secret.secretRef };
    }

    /** Whether the client has this secret: the same value, or the same named secret. */
    private static async hasSecret(
        client: ClientEntity | null,
        secret: SecretFieldValue,
    ): Promise<boolean> {
        if (isSecretRef(secret)) return client?.secretRef === secret.secretRef;
        return (
            !client?.secretRef &&
            !!client?.secret &&
            bcrypt.compare(secret, client.secret)
        );
    }

    private toClientData(
        client: ClientEntity,
        tenantId = client.tenantId,
    ): ClientData {
        return {
            clientId: client.clientId,
            description: client.description,
            tenantId,
            roles: client.roles,
            allowedPresentationConfigs: client.allowedPresentationConfigs,
            allowedIssuanceConfigs: client.allowedIssuanceConfigs,
            ...(client.secretRef
                ? { secret: { secretRef: client.secretRef } }
                : {}),
        };
    }

    /**
     * Rotate (regenerate) a client's secret.
     * Returns the new plain secret for one-time display.
     * @param tenantId - The tenant ID (null for tenant managers who can rotate any client's secret)
     * @param clientId - The client ID to rotate the secret for
     */
    async rotateClientSecret(
        tenantId: string | null,
        clientId: string,
        { replaceNamed = false }: { replaceNamed?: boolean } = {},
    ): Promise<string> {
        // Build query - if tenantId is null, allow cross-tenant access (for tenant managers)
        const whereClause: { clientId: string; tenant?: { id: string } } = {
            clientId,
        };
        if (tenantId) {
            whereClause.tenant = { id: tenantId };
        }

        const client = await this.repo.findOneByOrFail(whereClause);
        if (client.secretRef && !replaceNamed)
            throw new ClientSecretNamed(clientId, client.secretRef);
        const newSecret = randomBytes(32).toString("hex");
        const hashedSecret = await bcrypt.hash(newSecret, BCRYPT_ROUNDS);
        await this.repo.update(
            { clientId },
            {
                secret: hashedSecret,
                secretRef: null,
                tokensValidAfter: nextTokensValidAfter(client, false),
            },
        );
        return newSecret;
    }

    async setClientSecret(
        tenantId: string,
        clientId: string,
        secret: SecretFieldValue,
    ): Promise<void> {
        const client = await this.repo.findOneByOrFail({
            clientId,
            tenant: { id: tenantId },
        });
        // Setting the stored secret again, as a bundle apply with a literal
        // secret or the same named secret does, keeps the tokens issued with
        // it. A named secret is checked again all the same.
        if (isSecretRef(secret)) await this.storedSecret(tenantId, secret);
        if (await InternalClientsProvider.hasSecret(client, secret)) {
            return;
        }
        const stored = await this.storedSecret(tenantId, secret);
        await this.repo.update(
            { clientId, tenant: { id: tenantId } },
            {
                ...stored,
                tokensValidAfter: nextTokensValidAfter(client, false),
            },
        );
    }

    updateClient(
        tenantId: string,
        clientId: string,
        updateClientDto: UpdateClient,
    ) {
        return this.repo.update(
            { clientId, tenant: { id: tenantId } },
            updateClientDto,
        );
    }

    async removeClient(tenantId: string, clientId: string) {
        await this.repo.delete({ clientId, tenant: { id: tenantId } });
    }

    /** The clients are rows of the tenant and go with it. */
    removeTenantClients(_tenantId: string): Promise<number> {
        return Promise.resolve(0);
    }

    countTenantClients(_tenantId: string): Promise<number> {
        return Promise.resolve(0);
    }

    async validateClientCredentials(
        clientId: string,
        clientSecret: string,
    ): Promise<ClientData | null> {
        const client = await this.repo.findOne({ where: { clientId } });
        const isValid = client?.secretRef
            ? await this.matchesNamedSecret(client, clientSecret)
            : !!client?.secret &&
              (await bcrypt.compare(clientSecret, client.secret));
        // The token names the credentials checked here, so a secret change
        // after this read still ends it.
        return isValid && client ? this.toCredentialData(client) : null;
    }

    /**
     * Whether `given` is the value of the secret of the tenant that the
     * client names, read now, so a replaced secret takes effect at the next
     * login. A secret that is missing, refused for the field or without a
     * value fails the login; the log names the secret, never a value. A
     * source that cannot be read fails the request.
     */
    private async matchesNamedSecret(
        client: ClientEntity,
        given: string,
    ): Promise<boolean> {
        const secretRef = client.secretRef!;
        if (!this.secretValues || !client.tenantId) return false;
        let expected: string;
        try {
            expected = (
                await this.secretValues.valueOf(
                    { secretRef },
                    clientSecretUse(client.tenantId),
                )
            ).reveal();
        } catch (error) {
            // A source that cannot be reached is no refusal: it fails the
            // request instead of answering as for a wrong secret.
            if (!isRefusedSecret(error)) throw error;
            this.logger.warn(
                `[${client.tenantId}] Login of client '${client.clientId}' refused: its secret '${secretRef}' cannot be used (${(error as Error).message})`,
            );
            return false;
        }
        // Digests of equal length, so the comparison takes the same time
        // whatever the lengths.
        return timingSafeEqual(
            createHash("sha256").update(given).digest(),
            createHash("sha256").update(expected).digest(),
        );
    }
}
