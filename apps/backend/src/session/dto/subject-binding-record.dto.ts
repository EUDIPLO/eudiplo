import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type {
    SubjectBindingDecision,
    SubjectBindingFieldRecord,
    SubjectBindingFieldResult,
    SubjectBindingOutcome,
    SubjectBindingRecord,
    SubjectBindingStage,
} from "../domain/subject-binding-record.js";

const PATH_ITEMS = { oneOf: [{ type: "string" }, { type: "integer" }] };

/** OpenAPI schema of {@link SubjectBindingFieldRecord}. */
export class SubjectBindingFieldRecordDto implements SubjectBindingFieldRecord {
    @ApiProperty({
        description: "Claim path in the presented credential.",
        type: "array",
        items: PATH_ITEMS,
    })
    presented!: Array<string | number>;

    @ApiProperty({
        description: "Claim path in the source claims.",
        type: "array",
        items: PATH_ITEMS,
    })
    source!: Array<string | number>;

    @ApiProperty({
        enum: ["match", "mismatch", "missing_presented", "missing_source"],
        description: "Comparison result of this claim pair.",
    })
    result!: SubjectBindingFieldResult;

    @ApiPropertyOptional({
        description:
            "SHA-256 of the normalised presented value, salted with the session ID (base64url). Absent when the value is missing.",
    })
    presentedDigest?: string;

    @ApiPropertyOptional({
        description:
            "SHA-256 of the normalised source value, salted with the session ID (base64url). Absent when the value is missing.",
    })
    sourceDigest?: string;
}

/** OpenAPI schema of {@link SubjectBindingRecord}. */
export class SubjectBindingRecordDto implements SubjectBindingRecord {
    @ApiProperty({ description: "Checked credential configuration." })
    credentialConfigurationId!: string;

    @ApiProperty({
        enum: ["credential_request", "deferred_completion"],
        description:
            "Where the source claims came from: the attribute provider (or offer claims) at the credential request, or a deferred completion.",
    })
    stage!: SubjectBindingStage;

    @ApiProperty({
        enum: ["match", "mismatch", "incomplete"],
        description: "Outcome of the check.",
    })
    outcome!: SubjectBindingOutcome;

    @ApiProperty({
        enum: ["issue", "defer", "reject"],
        description: "Action configured for the outcome, which was taken.",
    })
    action!: SubjectBindingDecision;

    @ApiPropertyOptional({
        description:
            "Credential query ID of the compared presented credential.",
    })
    credentialQueryId?: string;

    @ApiProperty({ description: "Time of the check (ISO 8601)." })
    checkedAt!: string;

    @ApiProperty({ type: [SubjectBindingFieldRecordDto] })
    fields!: SubjectBindingFieldRecordDto[];
}
