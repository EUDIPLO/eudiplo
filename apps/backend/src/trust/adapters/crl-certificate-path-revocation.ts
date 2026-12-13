import type * as x509 from "@peculiar/x509";
import type { CrlValidationService } from "../../crypto/key/cert/crl-validation.service.js";
import type {
    CertificatePathRevocation,
    CertificateRevocationStatus,
} from "../ports/certificate-path-revocation.js";

/**
 * Checks a certificate of a path against the CRLs its CRL distribution
 * points name, which `issuer` must have signed ({@link CrlValidationService}).
 */
export class CrlCertificatePathRevocation implements CertificatePathRevocation {
    constructor(
        private readonly crl: Pick<
            CrlValidationService,
            "checkCertificateRevocation"
        >,
    ) {}

    checkRevocation(
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
    ): Promise<CertificateRevocationStatus> {
        return this.crl.checkCertificateRevocation(cert.toString("base64"), [
            issuer.toString("base64"),
        ]);
    }
}
