import { kmsHostBoundSetting } from "@eudiplo/config-format/kms-catalogue.js";
import {
    ConflictException,
    Injectable,
    Logger,
    OnApplicationBootstrap,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Not, Repository } from "typeorm";
import { KeyChainEntity } from "../entities/key-chain.entity.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { KmsConfigService } from "./kms-config.service.js";
import {
    kmsProviderAssignedOnlyTo,
    kmsProviderHoldsOneKey,
    kmsProviderNotAssignedMessage,
    tenantOwnsKmsProvider,
} from "./kms-tenant-restrictions.js";

type TenantKmsFile = Pick<KmsConfig, "providers"> | null | undefined;

/**
 * Keeps the keys of a KMS provider that tenants share with their tenant.
 *
 * A provider of the global `kms.json`, and a tenant provider that acts with
 * a `${VAR}` placeholder or a secret reference, reaches the keys of every
 * tenant that uses it (tenantOwnsKmsProvider). Key chains name their key by
 * a provider ID and a key name or key ID, so a request must not be able to
 * choose that pair freely on such a provider. A tenant provider cannot use
 * the instance's host or AWS identity since 11.0; one stored before is
 * blocked (KmsConfigService). While key chains use it, the tenant's
 * configuration can drop it only once the operator assigned a catalogue
 * provider with its `id` to this tenant alone, which then takes the key
 * chains over (keyChainsLosingOwnProvider): on a provider other tenants use
 * too, a key label the tenant chose could be another tenant's key.
 */
@Injectable()
export class KmsKeyOwnershipService implements OnApplicationBootstrap {
    private readonly logger = new Logger(KmsKeyOwnershipService.name);

    constructor(
        @InjectRepository(KeyChainEntity)
        private readonly keyChains: Repository<KeyChainEntity>,
        private readonly kmsConfigService: KmsConfigService,
    ) {}

    private readonly locks = new Map<string, Promise<unknown>>();

    async onApplicationBootstrap(): Promise<void> {
        await this.reportUnassignedKeyChains();
        await this.reportSharedSingleKeyProviders();
    }

    /**
     * Why the tenant may not create a key chain on this provider, or
     * undefined. A provider with one key for all its key chains ({@link
     * kmsProviderHoldsOneKey}) hands that key to every tenant that creates a
     * key chain on it: the second tenant would sign with the first one's
     * key, and could attach the first one's certificate to it. So on a
     * provider tenants share, a tenant gets a key chain only while no other
     * tenant has one there. Only a provider the tenant alone can act as
     * (tenantOwnsKmsProvider) is its own matter. One of its configuration
     * that acts with a placeholder or a secret reference is not: with a
     * server and a credential ID of its choice it could record another
     * tenant's credential, and its key chains fall to the provider of the
     * global `kms.json` with that ID once it is removed.
     *
     * Callers ask again once the key chain is stored: two tenants that ask
     * at the same time both see no other.
     *
     * @param tenantFile the tenant's own configuration the adapter was
     * resolved with
     */
    async singleKeyProviderTaken(
        tenantId: string,
        adapter: { providerId: string; type: string },
        tenantFile: TenantKmsFile,
    ): Promise<string | undefined> {
        if (!kmsProviderHoldsOneKey(adapter.type)) return undefined;
        if (tenantOwnsKmsProvider(tenantFile, adapter.providerId)) {
            return undefined;
        }
        const others = await this.tenantsSharing(adapter.providerId, tenantId);
        if (others.length === 0) return undefined;
        // Names no tenant: who else uses the instance is not the caller's
        // to learn.
        return `KMS provider '${adapter.providerId}' has one key for all of its key chains, and a key chain of another tenant already uses it: a key chain of this tenant would sign with the same key. A provider of this kind serves one tenant. The operator adds a provider with a credential of its own for this tenant to the global kms.json.`;
    }

    /**
     * Log every provider of the global `kms.json` with one key for all its
     * key chains on which more than one tenant has key chains, as stored
     * before {@link singleKeyProviderTaken} refused the second tenant. Those
     * tenants sign with the same key; nothing is changed.
     */
    async reportSharedSingleKeyProviders(): Promise<void> {
        const providers = this.kmsConfigService
            .getGlobalConfig()
            .providers.filter((provider) =>
                kmsProviderHoldsOneKey(provider.type),
            );
        const sharing = await Promise.all(
            providers.map((provider) => this.tenantsSharing(provider.id)),
        );
        for (const [index, provider] of providers.entries()) {
            const tenants = sharing[index];
            if (tenants.length > 1) {
                const names = tenants.map((id) => `'${id}'`).join(", ");
                this.logger.warn(
                    `KMS provider '${provider.id}' (${provider.type}) has one key for all of its key chains, and the tenants ${names} have key chains on it: they sign with the same key, and each can attach another's certificate to it. Give every tenant a provider with a credential of its own and create its key chains again there.`,
                );
            }
        }
    }

    /**
     * The tenants with key chains on a shared provider of this ID, without
     * `except` and without tenants for which the ID is a provider only they
     * can act as. This errs on the side of refusing: a tenant whose provider
     * of that ID acts with a placeholder or a reference counts, although it
     * may reach another service.
     */
    private async tenantsSharing(
        providerId: string,
        except?: string,
    ): Promise<string[]> {
        const keyChains = await this.keyChains.find({
            where: {
                kmsProvider: providerId,
                ...(except === undefined ? {} : { tenantId: Not(except) }),
            },
            select: { tenantId: true },
            order: { tenantId: "ASC" },
        });
        const tenantIds = [
            ...new Set(keyChains.map((keyChain) => keyChain.tenantId)),
        ];
        const files = await Promise.all(
            tenantIds.map((tenantId) => this.storedFile(tenantId)),
        );
        return tenantIds.filter(
            (_tenantId, index) =>
                !tenantOwnsKmsProvider(files[index], providerId),
        );
    }

    /**
     * Log, once per key chain, every key chain on a provider of the global
     * `kms.json` whose `tenants` do not list the key chain's tenant, for
     * example after the operator removed the tenant from them. The keys of
     * such a key chain cannot be used until the tenant is listed again;
     * nothing is deleted.
     */
    async reportUnassignedKeyChains(): Promise<void> {
        const restricted = this.kmsConfigService
            .getGlobalConfig()
            .providers.filter((provider) => provider.tenants !== undefined)
            .map((provider) => provider.id);
        if (restricted.length === 0) return;
        const keyChains = await this.keyChains.find({
            where: { kmsProvider: In(restricted) },
            select: { id: true, tenantId: true, kmsProvider: true },
            order: { tenantId: "ASC", id: "ASC" },
        });
        for (const keyChain of keyChains) {
            if (
                await this.kmsConfigService.isUnassignedCatalogueProvider(
                    keyChain.kmsProvider,
                    keyChain.tenantId,
                )
            ) {
                this.logger.warn(
                    `Key chain '${keyChain.id}': ${kmsProviderNotAssignedMessage(keyChain.kmsProvider, keyChain.tenantId)}`,
                );
            }
        }
    }

    /**
     * Run `task` alone among the tasks of the tenant in this process that
     * either bind a key of a KMS provider to a key chain or change which
     * provider an ID names. Both read the tenant's `kms.json`, call the
     * provider and write afterwards; interleaved, a key chain could be
     * stored for a provider that was the tenant's own when it was checked
     * and is shared when it is used. Not reentrant.
     *
     * Across processes, the requests that reach these tasks hold the
     * tenant's configuration lock (ConfigImportJournalService), which
     * refuses a second writer: bundle imports take it themselves, and
     * ConfigGenerationInterceptor takes it for the routes of
     * ConfigResourceRouteService and for key imports. A new caller needs a
     * route that takes it too. This lock also orders the tasks of one
     * request and the imports of a startup.
     */
    async exclusive<T>(tenantId: string, task: () => Promise<T>): Promise<T> {
        const previous = this.locks.get(tenantId) ?? Promise.resolve();
        const run = previous.then(task, task);
        const settled = run.catch(() => undefined);
        this.locks.set(tenantId, settled);
        try {
            return await run;
        } finally {
            if (this.locks.get(tenantId) === settled) {
                this.locks.delete(tenantId);
            }
        }
    }

    /**
     * Replace the tenant's `kms.json` for a request: `write` runs unless key
     * chains would lose a provider of their own (keyChainsLosingOwnProvider).
     *
     * @param next the file after the write, null when it is deleted
     * @throws ConflictException with the reason
     */
    replaceTenantFile<T>(
        tenantId: string,
        next: TenantKmsFile,
        write: () => T | Promise<T>,
    ): Promise<T> {
        return this.exclusive(tenantId, async () => {
            const refusal = await this.keyChainsLosingOwnProvider(
                tenantId,
                next,
            );
            if (refusal) throw new ConflictException(refusal);
            return write();
        });
    }

    /**
     * The tenant's own KMS configuration as stored. One whose providers do
     * not load, for example because it names a variable that is not the
     * tenant's own, still says which providers are the tenant's own.
     */
    storedFile(tenantId: string): Promise<TenantKmsFile> {
        return this.kmsConfigService.getTenantFile(tenantId);
    }

    /**
     * Why a request of the tenant may not attach these keys of the provider
     * to a key chain, or undefined. On a provider the tenant shares with
     * others it may only name keys its key chains on that provider already
     * hold; any other key may belong to another tenant. A provider the tenant
     * does not have is left to the check that reports it.
     *
     * @param tenantFile the tenant's own configuration the provider is taken
     * from, when it is not the stored one (a bundle that also writes or
     * deletes it: null)
     */
    async refusedExternalKeys(
        tenantId: string,
        providerId: string,
        externalKeyIds: readonly string[],
        tenantFile?: TenantKmsFile,
    ): Promise<string | undefined> {
        // Null is a bundle that deletes the configuration.
        if (tenantFile === undefined)
            tenantFile = await this.storedFile(tenantId);
        if (tenantOwnsKmsProvider(tenantFile, providerId)) return undefined;
        // A provider of the global file the tenant is not assigned to is
        // left to the check that reports an unknown provider.
        const shared = this.kmsConfigService
            .getCatalogue(tenantId)
            .providers.some((provider) => provider.id === providerId);
        const inTenantFile = (tenantFile?.providers ?? []).some(
            (provider) => provider.id === providerId,
        );
        if (!shared && !inTenantFile) return undefined;

        const held = new Set<string>();
        for (const keyChain of await this.keyChains.find({
            where: { tenantId, kmsProvider: providerId },
            select: { id: true, externalKeyId: true, rootExternalKeyId: true },
        })) {
            if (keyChain.externalKeyId) held.add(keyChain.externalKeyId);
            if (keyChain.rootExternalKeyId) {
                held.add(keyChain.rootExternalKeyId);
            }
        }
        const foreign = externalKeyIds.find((id) => !held.has(id));
        if (foreign === undefined) return undefined;
        return `External KMS key '${foreign}' is not a key of this tenant on KMS provider '${providerId}', which the tenant shares with other tenants. A request can only refer to a key that a key chain of the tenant already holds on such a provider. To use another key, the operator adds the key chain to the tenant's configuration folder.`;
    }

    /**
     * Why a request may not replace the tenant's `kms.json` with `next`
     * (null: delete it), or undefined. A provider only the tenant can act as
     * must stay one while key chains of the tenant use it: without it they
     * would resolve the same provider ID to a provider other tenants use, now
     * or when the operator adds one with that ID, and
     * the key names the tenant chose for its own provider could be keys of
     * another tenant there. Used by replaceTenantFile and by plans.
     */
    async keyChainsLosingOwnProvider(
        tenantId: string,
        next: TenantKmsFile,
    ): Promise<string | undefined> {
        const stored = await this.storedFile(tenantId);
        const global = this.kmsConfigService.getCatalogue(tenantId).providers;
        const lost = (stored?.providers ?? [])
            .map((provider) => provider.id)
            .filter((id) => {
                const before = stored?.providers.find((p) => p.id === id);
                // Stored before 11.0 with a host-bound setting: its key chains
                // move to a catalogue provider with its id once the tenant's
                // entry goes, which the operator decides by assigning that
                // provider to this tenant alone.
                if (before && kmsHostBoundSetting(before)) {
                    if ((next?.providers ?? []).some((p) => p.id === id))
                        return false;
                    // A provider of the catalogue that other tenants use too could hold
                    // a key with a label the tenant chose under 10.x.
                    return !global.some(
                        (p) =>
                            p.id === id &&
                            kmsProviderAssignedOnlyTo(p, tenantId),
                    );
                }
                if (!tenantOwnsKmsProvider(stored, id)) return false;
                if (tenantOwnsKmsProvider(next, id)) return false;
                const after =
                    (next?.providers ?? []).find((p) => p.id === id) ??
                    global.find((p) => p.id === id);
                // Also without a provider of that ID afterwards: one that is
                // added later would take the key chains over. Keys held in
                // the database row name no key of a provider.
                return (after ?? before)?.type !== "db";
            });
        if (lost.length === 0) return undefined;
        const using = await this.keyChains.find({
            where: { tenantId, kmsProvider: In(lost) },
            select: { id: true, kmsProvider: true },
            order: { id: "ASC" },
        });
        if (using.length === 0) return undefined;
        const provider = using[0].kmsProvider;
        const ids = using
            .filter((keyChain) => keyChain.kmsProvider === provider)
            .map((keyChain) => `'${keyChain.id}'`)
            .join(", ");
        const blocked = stored?.providers.find((p) => p.id === provider);
        if (blocked && kmsHostBoundSetting(blocked))
            return `KMS provider '${provider}' of the tenant's configuration, which cannot be used since 11.0, holds the keys of key chain ${ids}. It can be removed once the operator has added a provider with the id '${provider}' to the global kms.json whose tenants list only '${tenantId}': the key chains then use that provider. Until then, keep it unchanged or delete the key chains first.`;
        return `KMS provider '${provider}' of the tenant's configuration holds the keys of key chain ${ids}. Without it, these key chains would use a provider '${provider}' that other tenants use too, now or once one with that ID exists. Delete the key chains first, or keep the provider with its own credentials.`;
    }
}
