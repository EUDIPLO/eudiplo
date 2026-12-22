import * as x509 from "@peculiar/x509";
import type { CertificateSubjectDefaults } from "./certificate-subject-defaults.js";

/**
 * Subject of a generated certificate: country, organization if configured,
 * then the common name, one attribute per RDN.
 */
export function generatedSubject(
    { country, organization }: CertificateSubjectDefaults,
    commonName: string,
): x509.Name {
    const names: x509.JsonNameParams = [
        { C: [nameValue(country)] },
        ...(organization ? [{ O: [nameValue(organization)] }] : []),
        { CN: [nameValue(commonName)] },
    ];
    return new x509.Name(names);
}

/**
 * The text as it is, with its string type. `@peculiar/x509` interprets a
 * plain string: it unescapes it, unquotes it and reads `#` as hex.
 */
function nameValue(text: string): x509.JsonAttributeObject {
    return x509.Name.isPrintableString(text)
        ? { printableString: text }
        : { utf8String: text };
}
