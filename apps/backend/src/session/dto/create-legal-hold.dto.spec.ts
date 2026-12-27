import { describe, expect, it } from "vitest";
import { CreateLegalHoldDto } from "./create-legal-hold.dto.js";

const id = "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b";
const accepts = (sessionId: string) =>
    CreateLegalHoldDto.schema.safeParse({ sessionId, reason: "case 1" })
        .success;

describe("CreateLegalHoldDto", () => {
    it.each([id, id.toUpperCase(), ` ${id} `])(
        "accepts the session ID %j",
        (sessionId) => expect(accepts(sessionId)).toBe(true),
    );

    it.each(["", "order-4711", `{${id}}`, id.replaceAll("-", ""), `${id}0`])(
        "refuses the session ID %j, which is no UUID",
        (sessionId) => expect(accepts(sessionId)).toBe(false),
    );
});
