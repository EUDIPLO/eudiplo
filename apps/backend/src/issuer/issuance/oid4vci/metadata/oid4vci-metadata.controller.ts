import { Controller, Get, Header, Param } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { CredentialsService } from "../../../configuration/credentials/credentials.service.js";
import { VCT } from "../../../configuration/credentials/dto/vct.dto.js";

@ApiTags("OID4VCI")
@Controller("issuers/:tenantId/credentials-metadata")
export class Oid4vciMetadataController {
    constructor(private readonly credentialsService: CredentialsService) {}

    /**
     * Retrieves the VCT (Verifiable Credential Type) type metadata EUDIPLO
     * hosts for a credential configuration. The body is sent as serialized
     * once, so it matches the `vct#integrity` of the credentials issued with
     * it byte for byte.
     * @param id - The identifier of the credential configuration.
     */
    @Get("vct/:id")
    @Header("Content-Type", "application/json")
    @ApiOkResponse({ type: VCT })
    vct(
        @Param("id") id: string,
        @Param("tenantId") tenantId: string,
    ): Promise<string> {
        return this.credentialsService.getHostedVctDocument(id, tenantId);
    }
}
