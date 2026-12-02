import { Logger } from "@nestjs/common";
import type { SessionStore } from "../../../../session/application/session-store.js";
import { withCredentialConfigVersion } from "../../../../session/domain/session-credential-config-versions.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { CredentialConfigVersionRecorder } from "../ports/credential-config-version-recorder.js";

/**
 * Writes the version to the stored session, only when it differs from the
 * recorded one, so that a batch of credentials writes at most once. The
 * whole list is written: when two credential requests of one session for
 * different configurations store a new version at the same time, the later
 * write may put the other entry back to its earlier version. Only the record
 * is affected; `credential.prepared` names the version of each credential.
 */
export class SessionStoreCredentialConfigVersionRecorder
    implements CredentialConfigVersionRecorder
{
    private readonly logger = new Logger(
        SessionStoreCredentialConfigVersionRecorder.name,
    );

    constructor(
        private readonly sessions: Pick<SessionStore, "updateForTenant">,
    ) {}

    async record(
        session: SessionData,
        credentialConfigurationId: string,
        version: number,
    ): Promise<void> {
        const recorded = session.credentialConfigVersions?.find(
            (entry) =>
                entry.credentialConfigurationId === credentialConfigurationId,
        );
        if (recorded?.version === version) return;
        session.credentialConfigVersions = withCredentialConfigVersion(
            session.credentialConfigVersions,
            { credentialConfigurationId, version },
        );
        try {
            await this.sessions.updateForTenant(session.tenantId, session.id, {
                credentialConfigVersions: session.credentialConfigVersions,
            });
        } catch (error) {
            this.logger.warn(
                `[${session.tenantId}] Could not record version ${version} of credential configuration ${credentialConfigurationId} on session ${session.id}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        }
    }
}
