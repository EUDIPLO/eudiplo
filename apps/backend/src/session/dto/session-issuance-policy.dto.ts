import { ApiProperty } from "@nestjs/swagger";
import type { SessionIssuancePolicy } from "../domain/session-data.js";

/** OpenAPI schema of {@link SessionIssuancePolicy}. */
export class SessionIssuancePolicyDto implements SessionIssuancePolicy {
    @ApiProperty({
        description: "Credential configuration the policy applies to.",
    })
    credentialConfigurationId!: string;

    @ApiProperty({ description: "ID of the issuance policy." })
    policyId!: string;

    @ApiProperty({
        description:
            "Version of the policy that applied when the offer was created or, once a credential was requested, when it was issued.",
    })
    version!: number;

    @ApiProperty({
        description:
            "Policy OID that credentials of this configuration carry as `credential_policy_oid`.",
    })
    oid!: string;
}
