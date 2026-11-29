import * as x509 from "@peculiar/x509";

/**
 * What the subject of the signing certificate says against ETSI TS 119 602
 * clause 6.8.0: its country should be the scheme territory and its
 * organization the scheme operator. Warnings, not refusals: EUDIPLO signs
 * with the tenant's key chain, whose certificate it does not issue for the
 * scheme.
 * @param certificatePem the leaf of the signing key chain, PEM
 */
export function signerSubjectWarnings(
    certificatePem: string | undefined,
    territory: string,
    operatorName: string,
): string[] {
    if (!certificatePem) {
        return [
            "The signing key chain has no certificate, so its subject could not be compared with the scheme territory and operator (ETSI TS 119 602 clause 6.8.0).",
        ];
    }
    let subject: x509.Name;
    try {
        subject = new x509.X509Certificate(certificatePem).subjectName;
    } catch (error) {
        return [
            `The signing certificate could not be read (${error instanceof Error ? error.message : String(error)}), so its subject could not be compared with the scheme territory and operator (ETSI TS 119 602 clause 6.8.0).`,
        ];
    }
    const country = subject.getField("C");
    const organization = subject.getField("O");
    const warnings: string[] = [];
    if (!country.includes(territory)) {
        warnings.push(
            `The subject of the signing certificate names country ${country.length ? country.join(", ") : "none"}, not the scheme territory ${territory} (ETSI TS 119 602 clause 6.8.0).`,
        );
    }
    if (!organization.includes(operatorName)) {
        warnings.push(
            `The subject of the signing certificate names organization ${organization.length ? organization.map((name) => JSON.stringify(name)).join(", ") : "none"}, not the scheme operator ${JSON.stringify(operatorName)} (ETSI TS 119 602 clause 6.8.0).`,
        );
    }
    return warnings;
}
