export const SECRET_USAGE = Symbol("SECRET_USAGE");

/** Finds the resources of a tenant that name a secret, as `<Kind> '<id>'`. */
export type SecretUsageFinder = (
    tenantId: string,
    secretId: string,
) => Promise<string[]>;

/**
 * Where the secrets of tenants are used. Each feature whose fields can name
 * a secret registers a finder, so that a secret in use is not deleted.
 */
export class SecretUsage {
    private readonly finders: SecretUsageFinder[] = [];

    register(finder: SecretUsageFinder): void {
        this.finders.push(finder);
    }

    /** Every resource of the tenant that names the secret. */
    async usedBy(tenantId: string, secretId: string): Promise<string[]> {
        const found = await Promise.all(
            this.finders.map((finder) => finder(tenantId, secretId)),
        );
        return found.flat().sort();
    }
}
