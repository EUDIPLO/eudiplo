/** Country and organization in the subject of generated certificates. */
export interface CertificateSubjectDefaults {
    /** countryName, two uppercase letters. */
    country: string;
    /** organizationName; without one, the subject names none. */
    organization?: string;
}

/** Used when nothing is configured. */
export const DEFAULT_CERTIFICATE_SUBJECT: CertificateSubjectDefaults = {
    country: "DE",
};
