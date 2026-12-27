import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";

/**
 * How the recorded sides are stored: sorted and comma-separated in one text
 * column, `null` for none, so that a side can be added with a comparison
 * of the stored value on SQLite and PostgreSQL alike.
 */
export function storedSides(
    sides: readonly ConfigurationSide[] | null | undefined,
): string | null {
    return sides?.length
        ? [...new Set(sides)].sort((a, b) => a.localeCompare(b)).join(",")
        : null;
}

/** The sides of a stored value of {@link storedSides}. */
export function sidesOfStored(
    stored: string | null | undefined,
): ConfigurationSide[] {
    return stored ? (stored.split(",") as ConfigurationSide[]) : [];
}

/** Reads and writes the `sides` column of a webhook endpoint. */
export const webhookEndpointSidesTransformer = {
    to: storedSides,
    from: sidesOfStored,
};
