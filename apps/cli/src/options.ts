export function readStringFlag(
    flags: Record<string, string | boolean>,
    name: string,
): string | undefined {
    const value = flags[name];
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Reads the instance name without treating an explicit empty value as omitted. */
export function readInstanceFlag(
    flags: Record<string, string | boolean>,
): string | undefined {
    if (flags.instance === "") {
        throw new Error("--instance must not be empty.");
    }
    return readStringFlag(flags, "instance");
}
