import { Controller, Get, Header, Param, StreamableFile } from "@nestjs/common";
import {
    ApiOkResponse,
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import { cborEncode } from "@owf/cose";
import { CertService } from "./cert/cert.service.js";
import { certificateDers } from "./domain/credential-headers.js";

/** RFC 8555, section 9.1: PEM certificates, leaf first. */
const PEM_CHAIN_MEDIA_TYPE = "application/pem-certificate-chain";
/** RFC 9360, section 4.1: a COSE_X509 certificate chain. */
const COSE_CHAIN_MEDIA_TYPE = "application/cose-x509; usage=chain";

/** A thumbprint names one chain, which never changes; whether it is served can. */
const CACHE_CONTROL = "public, max-age=3600";

const NOT_FOUND = {
    status: 404,
    description:
        "The tenant has no attestation key chain with this ID, or no unexpired chain of it has a leaf with this thumbprint",
};

/**
 * Serves the certificate chains that the `x5u` header of credentials points
 * at: PEM for SD-JWT VC (RFC 7515, section 4.1.5), COSE_X509 for mDOC
 * (RFC 9360, label 35).
 */
@ApiTags("Issuer")
@Controller("issuers/:tenantId/key-chains/:keyChainId/certificates")
export class CertificateChainPublicController {
    constructor(private readonly certService: CertService) {}

    @Get(":thumbprint")
    @Header("Content-Type", PEM_CHAIN_MEDIA_TYPE)
    @Header("Cache-Control", CACHE_CONTROL)
    @ApiOperation({
        summary: "Get the certificate chain of a credential signing key (PEM)",
        description:
            "The PEM certificate chain, leaf first and without the trust anchor, whose leaf has this base64url SHA-256 thumbprint (`x5t#S256`): of the attestation key chain's active key or of a retired key whose chain has not expired. SD-JWT VC credentials signed with a key chain that sets `credentialHeaders.x5u` name this URL in `x5u`.",
    })
    @ApiProduces(PEM_CHAIN_MEDIA_TYPE)
    @ApiOkResponse({ description: "PEM certificate chain, leaf first" })
    @ApiResponse(NOT_FOUND)
    async getCertificateChain(
        @Param("tenantId") tenantId: string,
        @Param("keyChainId") keyChainId: string,
        @Param("thumbprint") thumbprint: string,
    ): Promise<string> {
        const chain = await this.certService.publishedCertificateChain(
            tenantId,
            keyChainId,
            thumbprint,
        );
        return `${chain.map((pem) => pem.trim()).join("\n")}\n`;
    }

    @Get(":thumbprint/cose")
    @Header("Content-Type", COSE_CHAIN_MEDIA_TYPE)
    @Header("Cache-Control", CACHE_CONTROL)
    @ApiOperation({
        summary:
            "Get the certificate chain of a credential signing key (COSE_X509)",
        description:
            "The same chain as the PEM form, as `application/cose-x509` (RFC 9360, section 4.3): a CBOR sequence of DER certificates as byte strings, leaf first. mDOC credentials signed with a key chain that sets `credentialHeaders.x5u` name this URL in the `x5u` of the IssuerAuth protected header.",
    })
    @ApiProduces(COSE_CHAIN_MEDIA_TYPE)
    @ApiOkResponse({
        description: "CBOR sequence of DER certificates, leaf first",
    })
    @ApiResponse(NOT_FOUND)
    async getCoseCertificateChain(
        @Param("tenantId") tenantId: string,
        @Param("keyChainId") keyChainId: string,
        @Param("thumbprint") thumbprint: string,
    ): Promise<StreamableFile> {
        const chain = await this.certService.publishedCertificateChain(
            tenantId,
            keyChainId,
            thumbprint,
        );
        // RFC 9360, section 4.3: a CBOR sequence of bstr, leaf first.
        return new StreamableFile(
            Buffer.concat(certificateDers(chain).map((der) => cborEncode(der))),
        );
    }
}
