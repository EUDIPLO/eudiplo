/**
 * Base class for authorization-server problems that surface while building
 * offers or issuer metadata. Inbound adapters map them to HTTP 400 with the
 * error message.
 */
export abstract class AuthorizationServerError extends Error {}

/** No enabled authorization server matches the request or configuration. */
export class AuthorizationServerNotConfigured extends AuthorizationServerError {
    constructor(message: string) {
        super(message);
        this.name = "AuthorizationServerNotConfigured";
    }
}

/**
 * A credential configuration of the offer names its authorization servers
 * (`authorizationServers`) and not the one the offer would use.
 */
export class AuthorizationServerNotAllowed extends AuthorizationServerError {
    /**
     * @param serverId the server the offer names; `undefined` when it names
     *   none and no enabled server fits all its configurations
     * @param configurationIds the configurations that refuse it, or that
     *   name their servers when none fits
     */
    constructor(
        readonly serverId: string | undefined,
        readonly configurationIds: readonly string[],
    ) {
        const noun =
            configurationIds.length > 1
                ? "the credential configurations"
                : "the credential configuration";
        const ids = configurationIds.map((id) => `'${id}'`).join(", ");
        const names = `${noun} ${ids} (authorizationServers)`;
        super(
            serverId === undefined
                ? `No enabled authorization server that this offer can use is allowed by ${names}`
                : `Authorization server '${serverId}' is not allowed by ${names}`,
        );
        this.name = "AuthorizationServerNotAllowed";
    }
}

/** The metadata of an external authorization server could not be fetched. */
export class AuthorizationServerMetadataUnavailable extends AuthorizationServerError {
    constructor() {
        super("Failed to fetch authorization server metadata");
        this.name = "AuthorizationServerMetadataUnavailable";
    }
}

/** An external authorization server failed the OpenID Federation trust policy. */
export class AuthorizationServerNotTrusted extends AuthorizationServerError {
    constructor(reason: string | undefined) {
        super(
            `Authorization server is not trusted by OpenID Federation policy: ${reason}`,
        );
        this.name = "AuthorizationServerNotTrusted";
    }
}
