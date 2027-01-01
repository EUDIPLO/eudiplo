import { describe, expect, it, vi } from "vitest";
import {
    bindSessionToLogContext,
    runWithLogContext,
} from "../../platform/observability/log-context.js";
import { presentationRedirectAnswer } from "./presentation-redirect-answer.js";

const session = { id: "session", tenantId: "tenant" };

function answer(redirectUri: unknown) {
    const warn = vi.fn();
    const note = vi.fn();
    const result = runWithLogContext(() => {
        bindSessionToLogContext(session, note);
        return presentationRedirectAnswer({ warn }, session, redirectUri, {
            response_code: "code",
        });
    });
    return { result, warn, note };
}

describe("presentationRedirectAnswer", () => {
    it("answers the redirect and reports nothing", () => {
        const { result, warn, note } = answer("https://shop.example/done");

        expect(result).toEqual({
            redirect_uri: "https://shop.example/done?response_code=code",
        });
        expect(warn).not.toHaveBeenCalled();
        expect(note).not.toHaveBeenCalled();
    });

    it("leaves out a webhook answer that is no string", () => {
        const { result, warn } = answer(42);

        expect(result).toEqual({});
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "session", tenantId: "tenant" },
            "The redirect is left out: redirectUri must be a string",
        );
    });

    it("leaves an unusable redirect out and says so, without the URI, in both logs", () => {
        const { result, warn, note } = answer("/done?email=max@example.com");

        const message =
            "The redirect is left out: redirectUri must be an absolute URI";
        expect(result).toEqual({});
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "session", tenantId: "tenant" },
            message,
        );
        expect(note).toHaveBeenCalledExactlyOnceWith(message);
    });
});
