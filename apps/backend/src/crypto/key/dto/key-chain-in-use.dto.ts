import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CodedErrorBody } from "../../../shared/common/coded-error-body.dto.js";
import {
    KEY_CHAIN_REFERENCE_KINDS,
    type KeyChainReferenceKind,
} from "../domain/key-chain-reference.js";

/** A configuration of the tenant that names the key chain. */
export class KeyChainReferenceDto {
    @ApiProperty({
        enum: KEY_CHAIN_REFERENCE_KINDS,
        description: "Kind of configuration that names the key chain.",
    })
    kind!: KeyChainReferenceKind;

    @ApiPropertyOptional({
        description:
            "ID of the configuration. Absent for the key chain defaults and the issuance configuration, of which a tenant has one each, and for configurations the caller may not read.",
    })
    id?: string;

    @ApiPropertyOptional({
        description:
            "Description of the configuration; absent for configurations the caller may not read.",
    })
    description?: string;
}

/** Body of the 409 response when a key chain that is still named is deleted. */
export class KeyChainInUseDto extends CodedErrorBody({
    code: "KEY_CHAIN_IN_USE",
    description: "Configurations still name the key chain.",
    path: "/api/key-chain/pid-signing",
    timestamp: "2026-10-17T12:00:00.000Z",
}) {
    @ApiProperty({
        description:
            "Names the configurations the caller may read and counts the others.",
        example:
            'Key chain "pid-signing" is still used by the issuance configuration and 1 credential config ("pid"). Remove these references before deleting the key chain.',
    })
    message!: string;

    @ApiProperty({ type: [KeyChainReferenceDto] })
    references!: KeyChainReferenceDto[];
}
