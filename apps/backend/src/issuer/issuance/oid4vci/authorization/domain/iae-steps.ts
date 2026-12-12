/**
 * Which steps the wallet completes at the interactive authorization endpoint
 * (IAE) for the credential configurations it covers.
 *
 * The code the IAE issues is redeemed for an access token whose
 * `authorization_details` the token endpoint derives from the request's
 * `authorization_details` and the offer (see `authorization-details.ts`). The
 * IAE has to require the steps of every configuration that token authorizes,
 * not only of the first one the wallet names.
 */

/** Minimal shape of a configured IAE action. */
interface IaeStep {
    type: string;
    presentationConfigId?: string;
    url?: string;
    authenticSourceId?: string;
}

/**
 * Steps that ask the same thing of the user count once. `label`,
 * `description` and `callbackUrl` only describe a step; EUDIPLO does not act
 * on them, so they do not make a step different.
 */
function stepKey(step: IaeStep): string {
    return JSON.stringify([
        step.type,
        step.presentationConfigId ?? null,
        step.url ?? null,
        step.authenticSourceId ?? null,
    ]);
}

/**
 * The steps of several credential configurations: their `iaeActions`
 * concatenated in configuration order. A step that asks for the same
 * presentation configuration, the same web page or the same authentic
 * source as an earlier one is dropped; the first occurrence (and its label)
 * is kept.
 */
export function combineIaeSteps<T extends IaeStep>(
    stepLists: readonly (readonly T[] | undefined | null)[],
): T[] {
    const seen = new Set<string>();
    const combined: T[] = [];
    for (const steps of stepLists) {
        for (const step of steps ?? []) {
            const key = stepKey(step);
            if (!seen.has(key)) {
                seen.add(key);
                combined.push(step);
            }
        }
    }
    return combined;
}
