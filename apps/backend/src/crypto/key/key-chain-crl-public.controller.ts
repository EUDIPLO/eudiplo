import { Controller, Get, Header, Param, StreamableFile } from "@nestjs/common";
import {
    ApiOkResponse,
    ApiOperation,
    ApiProduces,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import { KeyChainCrlService } from "./cert/key-chain-crl.service.js";

/** RFC 5280, section 4.2.1.13 and RFC 2585, section 4.2: a DER CRL. */
const CRL_MEDIA_TYPE = "application/pkix-crl";

/**
 * Serves the CRL named by the CRL distribution point of document signer
 * certificates that an attestation key chain's internal CA issues.
 */
@ApiTags("Issuer")
@Controller("issuers/:tenantId/key-chains/:keyChainId/crl")
export class KeyChainCrlPublicController {
    constructor(private readonly crls: KeyChainCrlService) {}

    @Get()
    @Header("Content-Type", CRL_MEDIA_TYPE)
    // A new CRL is issued each UTC day; caches may keep one for an hour.
    @Header("Cache-Control", "public, max-age=3600")
    @ApiOperation({
        summary: "Get the CRL of an attestation key chain's CA",
        description:
            "The DER CRL of the CA of an attestation key chain, in the ISO/IEC 18013-5 Annex B CRL profile, when EUDIPLO holds the CA key and the CA certificate names PUBLIC_URL as issuing authority. Document signer certificates the CA issues name this URL as their CRL distribution point. EUDIPLO revokes no certificate, so the CRL lists none. thisUpdate is the start of the current UTC day, nextUpdate seven days later, the CRL number thisUpdate in seconds.",
    })
    @ApiProduces(CRL_MEDIA_TYPE)
    @ApiOkResponse({ description: "DER CRL" })
    @ApiResponse({
        status: 404,
        description:
            "The tenant has no attestation key chain with this ID, or EUDIPLO does not publish the CRL of its CA",
    })
    async getCrl(
        @Param("tenantId") tenantId: string,
        @Param("keyChainId") keyChainId: string,
    ): Promise<StreamableFile> {
        return new StreamableFile(await this.crls.crl(tenantId, keyChainId));
    }
}
