/** Injection token of {@link TrustListSettings}. */
export const TRUST_LIST_SETTINGS = Symbol("TRUST_LIST_SETTINGS");

/** What the managed trust lists need from the environment. */
export interface TrustListSettings {
    /** `PUBLIC_URL`, below which the lists and their versions are served. */
    publicUrl: string;
}
