import type { SecretRef } from "../../../platform/secrets/domain/secret-field-value.js";
import { ConflictError } from "../../../shared/domain/conflict-error.js";
import { NotSupportedError } from "../../../shared/domain/not-supported-error.js";
import type { Role } from "../../roles/role.enum.js";

export interface ClientData {
    clientId: string;
    tenantId?: string | null;
    description?: string | null;
    roles: Role[];
    allowedPresentationConfigs?: string[] | null;
    allowedIssuanceConfigs?: string[] | null;
    /**
     * The secret of the tenant that is the client's secret, when the client
     * names one. A client with its own (hashed) secret shows none.
     */
    secret?: SecretRef;
    /**
     * When the client was created or got its current secret; its tokens
     * must name this instant. Only `getClientById` and
     * `validateClientCredentials` set it; it is not part of the client API.
     */
    tokensValidAfter?: Date | null;
}

export interface CreatedClient extends ClientData {
    clientSecret?: string;
}

/** A client ID is already used by a client of this or another tenant. */
export class ClientIdTaken extends ConflictError {
    constructor(clientId: string) {
        super(`Client ID '${clientId}' is already in use`);
    }
}

/** With `OIDC_PROVIDER=generic`, the identity provider manages the clients. */
export class ClientsManagedByIdentityProvider extends NotSupportedError {
    static readonly MESSAGE =
        "Clients are managed in the identity provider (OIDC_PROVIDER=generic).";

    constructor() {
        super(ClientsManagedByIdentityProvider.MESSAGE);
        this.name = "ClientsManagedByIdentityProvider";
    }
}

/**
 * The client's secret is a secret of the tenant: it changes with that secret,
 * not by a rotation here.
 */
export class ClientSecretNamed extends ConflictError {
    constructor(clientId: string, secretId: string) {
        super(
            `Client '${clientId}' uses the secret '${secretId}' of the tenant as its secret. Replace the value of that secret, or give the client another secret.`,
        );
        this.name = "ClientSecretNamed";
    }
}

/**
 * Why a client of this authentication mode cannot name a secret of the
 * tenant as its secret: Keycloak checks the logins and keeps its own copy of
 * the secret, which a replaced secret of the tenant would not reach.
 */
export const NAMED_CLIENT_SECRET_KEYCLOAK =
    "secret: a client can name a secret of the tenant only with the built-in authorization server. Keycloak checks the logins with its own copy of the secret, so give the client the value instead.";

/** The backend was built without the tenant's secrets, so no client can name one. */
export class TenantSecretsUnavailable extends NotSupportedError {
    constructor() {
        super("secret: the backend reads no secrets of tenants here");
        this.name = "TenantSecretsUnavailable";
    }
}
