export const EVENT_REGISTER_SETTINGS = Symbol("EVENT_REGISTER_SETTINGS");

export interface EventRegisterSettings {
    /** Whether new events keep the session's `reference`. */
    storeReference: boolean;
}
