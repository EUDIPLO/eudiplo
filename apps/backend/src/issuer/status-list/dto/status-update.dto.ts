import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { STATUS_CHANGE_COMMENT_MAX_LENGTH } from "../domain/status-change.js";

/** The reason and comment every status change request may carry. */
export const StatusChangeReasonFields = {
    reason: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
            "Why the status is changed: one of the reason codes of `STATUS_CHANGE_REASONS` (default: subject_request, subscriber_request, attribute_invalid, source_changed, fraud, security_compromise, policy_non_compliance, wallet_revoked, legal_requirement, other); another code is rejected with 400. Stored with every changed entry together with the requesting client or user, reported in the audit log and the `credentials.status_changed` event, never published in the status list.",
        ),
    comment: z
        .string()
        .min(1)
        .max(STATUS_CHANGE_COMMENT_MAX_LENGTH)
        .optional()
        .describe(
            "Free text about the change, stored and reported like `reason`. Do not put personal data here that the audit log must not keep.",
        ),
};

const StatusUpdateSchema = z
    .object({
        sessionId: z
            .string()
            .min(1)
            .describe(
                "Session identifier used to locate credentials for status updates.",
            ),
        credentialConfigurationId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "Optional credential configuration id. If omitted, all credentials linked to the session are updated.",
            ),
        status: z
            .number()
            .int()
            .min(0)
            .max(2)
            .describe(
                "New credential status: 0 = valid, 1 = revoked, 2 = suspended. The value must fit every status list the credentials use: suspension needs lists with at least 2 bits per entry, otherwise the request is rejected with 400 and no status is changed.",
            ),
        ...StatusChangeReasonFields,
    })
    .describe(
        "Request payload for updating credential status entries by session.",
    )
    .strict();

export class StatusUpdateDto extends createZodDto(StatusUpdateSchema) {}

const StatusUpdateByReferenceSchema = z
    .object({
        reference: z
            .string()
            .min(1)
            .max(255)
            .describe(
                "The `reference` given with the offers. Every credential issued for an offer with this reference is updated, also after its session was deleted; for credentials issued before EUDIPLO recorded the reference with the status entry, only the sessions that still exist are found.",
            ),
        credentialConfigurationId:
            StatusUpdateSchema.shape.credentialConfigurationId,
        status: StatusUpdateSchema.shape.status,
        ...StatusChangeReasonFields,
    })
    .describe("Request payload for updating credential status by reference.")
    .strict();

export class StatusUpdateByReferenceDto extends createZodDto(
    StatusUpdateByReferenceSchema,
) {}
