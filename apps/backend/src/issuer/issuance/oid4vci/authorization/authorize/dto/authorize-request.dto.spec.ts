import { describe, expect, it } from "vitest";
import { AuthorizeQueries } from "./authorize-request.dto.js";

const parse = (body: Record<string, unknown>) =>
    AuthorizeQueries.schema.safeParse(body);

describe("AuthorizeQueries", () => {
    const request = {
        response_type: "code",
        client_id: "wallet",
        redirect_uri: "https://wallet.example/cb",
        code_challenge: "challenge",
        code_challenge_method: "S256",
        state: "state-1",
    };

    it("ignores unrecognized parameters", () => {
        expect(parse({ ...request, "9Ze3x7hgWZUwD9uy": "x" }).data).toEqual(
            request,
        );
    });

    it("still checks the type of known parameters", () => {
        expect(parse({ ...request, client_id: 42 }).success).toBe(false);
    });
});
