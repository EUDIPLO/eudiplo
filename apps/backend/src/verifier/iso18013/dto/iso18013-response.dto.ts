import { createZodDto } from "nestjs-zod";
import { z } from "zod";

/**
 * Longest `data` value the response endpoint accepts, in characters. A
 * base64url EncryptedResponse of this length decodes to about 768 KiB, far
 * more than a DeviceResponse with a portrait needs.
 */
export const ISO18013_RESPONSE_DATA_MAX_LENGTH = 1_048_576;

/**
 * The body is checked before it reaches `Buffer.from`: Node reads any value
 * with a `length` as array-like there, so `{"data":{"length":1500000000}}`
 * would allocate that many bytes and block the event loop while it does.
 *
 * `data` stays optional so the handler keeps its own answer for a body
 * without it; further members are dropped.
 */
export const Iso18013ResponseSchema = z
    .object({
        data: z
            .string()
            .max(ISO18013_RESPONSE_DATA_MAX_LENGTH)
            .optional()
            .describe(
                `The wallet's EncryptedResponse (ISO 18013-7 Annex C) as the Digital Credentials API returned it: base64url-encoded CBOR, at most ${ISO18013_RESPONSE_DATA_MAX_LENGTH.toLocaleString("en-US")} characters. Required: a body without it is refused with 400.`,
            ),
    })
    .strip();

/** What the page posts to the `response_uri` of an ISO 18013-7 offer. */
export class Iso18013ResponseDto extends createZodDto(Iso18013ResponseSchema) {
    data?: string;
}
