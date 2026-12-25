export const SESSION_LOGGING_SETTINGS = Symbol("SESSION_LOGGING_SETTINGS");

export type SessionStoreMode = "off" | "errors" | "all" | "verbose";

export interface SessionLoggingSettings {
    enabled: boolean;
    /** Which entries are stored; `off` when the session logger is disabled. */
    storeMode: SessionStoreMode;
}
