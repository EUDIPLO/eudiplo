import type { CredentialStatusChangedEvent } from "../domain/status-change.js";

export const CREDENTIAL_STATUS_CHANGE_SINK = Symbol(
    "CREDENTIAL_STATUS_CHANGE_SINK",
);

/**
 * Receives every stored status change, one event per session and credential
 * configuration: records it in the audit log and publishes it.
 */
export interface CredentialStatusChangeSink {
    changed(events: readonly CredentialStatusChangedEvent[]): Promise<void>;
}
