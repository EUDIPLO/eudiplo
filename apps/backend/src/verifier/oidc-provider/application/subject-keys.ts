import type { OidcClient } from "../domain/oidc-client.js";
import {
    legacySubjectKey,
    newSubjectKey,
    type OidcSubjectKey,
} from "../domain/subject-key.js";
import type { OidcClientRepository } from "../ports/oidc-client.repository.js";

/**
 * Gives a client with a subject but no key of its own one. A client from
 * before 11.3 gets the key derived from `MASTER_SECRET` that it used until
 * then, so its users keep their `sub`; from then on its key no longer
 * depends on `MASTER_SECRET`. Without `MASTER_SECRET` such a client could
 * not sign anyone in, so it gets a random key.
 *
 * Runs for all clients at startup, and for one client wherever its key is
 * needed: in a rolling upgrade, a replica of an older version may give a
 * client a subject after this replica has started.
 */
export class SubjectKeys {
    constructor(
        private readonly clients: Pick<
            OidcClientRepository,
            | "listWithSubjectAndNoKey"
            | "setSubjectKeyIfMissing"
            | "findForTenant"
        >,
        private readonly masterSecret: string | undefined,
        private readonly logger: { log(message: string): void },
        private readonly now: () => Date = () => new Date(),
    ) {}

    /** Stores a key for every client that lacks one; how many got one. */
    async backfill(): Promise<number> {
        const clients = await this.clients.listWithSubjectAndNoKey();
        // Each write touches its own row, so they can run at once.
        const written = await Promise.all(
            clients.map((client) =>
                this.clients.setSubjectKeyIfMissing(
                    client.tenantId,
                    client.id,
                    this.keyFor(client),
                ),
            ),
        );
        const stored = written.filter(Boolean).length;
        if (stored > 0) {
            this.logger.log(
                `Stored a subject key for ${stored} OpenID Connect client(s); their sub values no longer depend on MASTER_SECRET`,
            );
        }
        return stored;
    }

    /**
     * The client's key, stored first if it has a subject but no key; null
     * for a client without subject and key. Reads the key back, so two
     * writers agree on the one that was stored.
     */
    async ensure(client: OidcClient): Promise<OidcSubjectKey | null> {
        if (client.subjectKey) return client.subjectKey;
        if (!client.subject) return null;
        await this.clients.setSubjectKeyIfMissing(
            client.tenantId,
            client.id,
            this.keyFor(client),
        );
        const stored = await this.clients.findForTenant(
            client.tenantId,
            client.id,
        );
        return stored?.subjectKey ?? null;
    }

    private keyFor(client: OidcClient): OidcSubjectKey {
        // A carried-over key is dated with the client: it has been in use
        // since then, not since the upgrade.
        return this.masterSecret
            ? legacySubjectKey(
                  this.masterSecret,
                  client.createdAt ?? this.now(),
              )
            : newSubjectKey(this.now());
    }
}
