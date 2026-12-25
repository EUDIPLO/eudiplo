import {
    bindSessionToLogContext,
    runWithLogContext,
} from "../../src/platform/observability/log-context.js";

/** What `run` reports to the session log with `noteForSession`. */
export async function notesOf(run: () => Promise<unknown>): Promise<string[]> {
    const notes: string[] = [];
    await runWithLogContext(async () => {
        bindSessionToLogContext({ id: "s1", tenantId: "t1" }, (note) =>
            notes.push(note),
        );
        await run();
    });
    return notes;
}
