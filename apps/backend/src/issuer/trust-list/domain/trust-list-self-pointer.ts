import { TRUST_LIST_PROFILE_IDENTIFIERS } from "@eudiplo/config-format/trust-list-profile.js";
import type { LoTE } from "@owf/eudi-lote";

/** The list types that point to themselves (Tables D.1 and E.1). */
const SELF_POINTING_TYPES: ReadonlySet<string> = new Set([
    TRUST_LIST_PROFILE_IDENTIFIERS["pid-providers"].loteType,
    TRUST_LIST_PROFILE_IDENTIFIERS["wallet-providers"].loteType,
]);

/** The digital identity of a list's signing certificate (clause 6.3.13 b). */
export function selfPointerIdentity(certificateBase64: string) {
    return {
        X509Certificates: [
            {
                encoding: "urn:ietf:params:tls-cert-type:x509",
                specRef: "RFC5280",
                val: certificateBase64,
            },
        ],
    };
}

/** Where the list is served now, for {@link withCurrentSelfReferences}. */
export interface TrustListSelfReferences {
    /** The public URL of the list. */
    url: string;
    /** The certificate that signs the list now, Base64 DER. */
    signerCertificate: string;
    /**
     * The public versions endpoint, when the list publishes it as its second
     * SchemeInformationURI because the scheme names no URI of its own.
     */
    versionsUrl?: string;
}

/**
 * The list with the pointer to itself (Tables D.1 and E.1) naming where it is
 * served and the certificate that signs it now: a change of `PUBLIC_URL` or
 * a key rotation of the signing key chain may have changed both since the
 * list was built. The pointer is the one whose qualifier names the list's own
 * type, the first pointer if none does. With `versionsUrl`, the second
 * SchemeInformationURI is rewritten too. A list of another type, or one
 * without pointers, is returned as it is.
 */
export function withCurrentSelfReferences(
    lote: LoTE,
    current: TrustListSelfReferences,
): LoTE {
    const info = lote.ListAndSchemeInformation;
    const pointers = info.PointersToOtherLoTE;
    if (
        !info.LoTEType ||
        !SELF_POINTING_TYPES.has(info.LoTEType) ||
        !pointers?.length
    ) {
        return lote;
    }
    const own = pointers.findIndex((pointer) =>
        pointer.LoTEQualifiers?.some(
            (qualifier) => qualifier.LoTEType === info.LoTEType,
        ),
    );
    const index = own === -1 ? 0 : own;
    const schemeInformation = info.SchemeInformationURI;
    return {
        ...lote,
        ListAndSchemeInformation: {
            ...info,
            PointersToOtherLoTE: pointers.map((pointer, position) =>
                position === index
                    ? {
                          ...pointer,
                          LoTELocation: current.url,
                          ServiceDigitalIdentities: [
                              selfPointerIdentity(current.signerCertificate),
                          ],
                      }
                    : pointer,
            ),
            ...(current.versionsUrl && schemeInformation?.[1]
                ? {
                      SchemeInformationURI: schemeInformation.map(
                          (entry, position) =>
                              position === 1
                                  ? { ...entry, uriValue: current.versionsUrl! }
                                  : entry,
                      ),
                  }
                : {}),
        },
    };
}
