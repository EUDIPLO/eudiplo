import type { SessionData } from "../../../../session/domain/session-data.js";

export const CREDENTIAL_CONFIG_VERSION_RECORDER = Symbol(
    "CREDENTIAL_CONFIG_VERSION_RECORDER",
);

/**
 * Records on the session the version of the credential configuration a
 * credential was issued under (`session.credentialConfigVersions`).
 */
export interface CredentialConfigVersionRecorder {
    record(
        session: SessionData,
        credentialConfigurationId: string,
        version: number,
    ): Promise<void>;
}

/** Records nothing; for callers that issue without a stored session. */
export const NO_VERSION_RECORDING: CredentialConfigVersionRecorder = {
    record: async () => undefined,
};
