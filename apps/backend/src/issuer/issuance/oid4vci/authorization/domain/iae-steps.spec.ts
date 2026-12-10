import { describe, expect, it } from "vitest";
import { combineIaeSteps } from "./iae-steps.js";

describe("combineIaeSteps", () => {
    const pid = {
        type: "openid4vp_presentation",
        presentationConfigId: "pid",
        label: "PID",
    };
    const web = {
        type: "redirect_to_web",
        url: "https://issuer.example/register",
    };
    const mdl = { type: "openid4vp_presentation", presentationConfigId: "mdl" };

    it("concatenates the steps in configuration order", () => {
        expect(combineIaeSteps([[pid], undefined, [web, mdl]])).toEqual([
            pid,
            web,
            mdl,
        ]);
    });

    it("keeps the first of steps that ask the same thing", () => {
        expect(
            combineIaeSteps([
                [pid, web],
                [{ ...pid, label: "Again" }, { ...web, label: "Again" }, mdl],
            ]),
        ).toEqual([pid, web, mdl]);
    });

    it("is empty when no configuration has steps", () => {
        expect(combineIaeSteps([undefined, null, []])).toEqual([]);
    });
});
