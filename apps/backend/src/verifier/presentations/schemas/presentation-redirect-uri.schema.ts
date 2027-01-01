import { z } from "zod";
import { presentationRedirectProblem } from "../domain/presentation-redirect.js";

/** Redirect URI after a presentation; an empty string means no redirect. */
export const PresentationRedirectUriSchema = z
    .string()
    .superRefine((value, ctx) => {
        const problem = value && presentationRedirectProblem(value);
        if (problem) {
            ctx.addIssue({ code: "custom", message: `redirectUri ${problem}` });
        }
    });
