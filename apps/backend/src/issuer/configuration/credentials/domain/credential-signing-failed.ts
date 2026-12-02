/**
 * The signing service (the KMS provider of the key chain, such as a CSC
 * service or an HSM) failed to sign a credential: it did not answer or
 * refused the call. Nothing was issued, and the same request can succeed
 * once the service is back. The message is fixed; the service's error is
 * kept as `cause` for the log only, since it may describe internals of the
 * provider.
 */
export class CredentialSigningFailed extends Error {
    constructor(cause: unknown) {
        super("The credential could not be signed", { cause });
        this.name = "CredentialSigningFailed";
    }

    /** The message and the signing service's error, for the log. */
    get logMessage(): string {
        const cause =
            this.cause instanceof Error
                ? this.cause.message
                : String(this.cause);
        return `${this.message}: ${cause}`;
    }
}

/**
 * Wraps a call to the signing service, so that its failures become
 * {@link CredentialSigningFailed}. Errors of the code around it, such as
 * building or encoding the credential, keep their own type: sending the
 * request again would not help with those.
 */
export function signingServiceCall<A extends unknown[], R>(
    call: (...args: A) => R | Promise<R>,
): (...args: A) => Promise<R> {
    return async (...args: A) => {
        try {
            return await call(...args);
        } catch (error) {
            throw new CredentialSigningFailed(error);
        }
    };
}
