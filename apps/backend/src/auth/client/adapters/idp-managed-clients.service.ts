import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type { SecretFieldValue } from "../../../platform/secrets/domain/secret-field-value.js";
import { ClientsProvider } from "../client.provider.js";
import {
    type ClientData,
    ClientsManagedByIdentityProvider,
    type CreatedClient,
} from "../domain/client-data.js";
import { ClientEntity } from "../entities/client.entity.js";
import type { CreateClient, UpdateClient } from "../schemas/client.schema.js";

/**
 * Clients with `OIDC_PROVIDER=generic`: the identity provider manages them,
 * and EUDIPLO creates no client records. Records left from an earlier mode
 * are read, so a client created with Keycloak keeps its resource limits and
 * its tenant; other tokens get no limits. Every other call fails, which the
 * HTTP boundary answers with `501`.
 */
@Injectable()
export class IdpManagedClientsProvider extends ClientsProvider {
    constructor(
        @InjectRepository(ClientEntity)
        private readonly clientRepo: Repository<ClientEntity>,
    ) {
        super();
    }

    private unsupported(): never {
        throw new ClientsManagedByIdentityProvider();
    }

    assertCanCreateClients(): void {
        this.unsupported();
    }

    async getClientById(clientId: string): Promise<ClientData | null> {
        const client = await this.clientRepo.findOne({ where: { clientId } });
        return client
            ? {
                  clientId: client.clientId,
                  description: client.description,
                  tenantId: client.tenantId,
                  roles: client.roles,
                  allowedIssuanceConfigs: client.allowedIssuanceConfigs,
                  allowedPresentationConfigs: client.allowedPresentationConfigs,
              }
            : null;
    }

    getClients(_tenantId: string): Promise<ClientData[]> {
        this.unsupported();
    }

    getClient(_tenantId: string, _clientId: string): Promise<ClientData> {
        this.unsupported();
    }

    getClientRoles(
        _tenantId: string,
        _clientId: string,
    ): Promise<string[] | undefined> {
        this.unsupported();
    }

    getReplacedClientRoles(
        _tenantId: string,
        _clientId: string,
    ): Promise<string[] | undefined> {
        // `addClient` is not supported, so a create takes over no client.
        return Promise.resolve(undefined);
    }

    addClient(_tenantId: string, _dto: CreateClient): Promise<CreatedClient> {
        this.unsupported();
    }

    updateClient(
        _tenantId: string,
        _clientId: string,
        _dto: UpdateClient,
    ): unknown {
        this.unsupported();
    }

    rotateClientSecret(
        _tenantId: string | null,
        _clientId: string,
    ): Promise<string> {
        this.unsupported();
    }

    setClientSecret(
        _tenantId: string,
        _clientId: string,
        _secret: SecretFieldValue,
    ): Promise<void> {
        this.unsupported();
    }

    removeClient(_tenantId: string, _clientId: string): Promise<void> {
        this.unsupported();
    }

    /** EUDIPLO neither sees nor changes the provider's clients. */
    removeTenantClients(_tenantId: string): Promise<number> {
        return Promise.resolve(0);
    }

    countTenantClients(_tenantId: string): Promise<number> {
        return Promise.resolve(0);
    }

    /**
     * Nothing to import: a configuration folder is imported through the
     * config bundle plan, which never calls this.
     */
    importForTenant(_tenantId: string): Promise<void> {
        return Promise.resolve();
    }
}
