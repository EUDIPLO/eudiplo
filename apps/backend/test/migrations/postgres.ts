import {
    PostgreSqlContainer,
    StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import pg from "pg";
import { afterAll } from "vitest";

/**
 * An empty PostgreSQL database for one migration suite. It has the getters of
 * a started container, so a suite reads it like one; `stop()` drops the
 * database.
 */
export interface PostgresDatabase {
    getHost(): string;
    getMappedPort(port: number): number;
    getUsername(): string;
    getPassword(): string;
    getDatabase(): string;
    getConnectionUri(): string;
    stop(): Promise<void>;
}

let container: Promise<StartedPostgreSqlContainer> | undefined;
let databases = 0;

/**
 * Stops the PostgreSQL container of this test file after its last suite.
 * Call it once at the top of every migration spec.
 *
 * Starting a container takes several seconds, so all suites of a file share
 * one and each gets its own database from {@link createPostgresDatabase}.
 */
export function useSharedPostgres(): void {
    afterAll(async () => {
        const started = container;
        container = undefined;
        // A failed start already failed the suites; do not report it twice.
        await (await started?.catch(() => undefined))?.stop();
    }, 60_000);
}

/**
 * Creates an empty database on the shared container, starting the container
 * on first use.
 */
export async function createPostgresDatabase(): Promise<PostgresDatabase> {
    container ??= new PostgreSqlContainer("postgres:alpine").start();
    const started = await container;
    const database = `migration_${++databases}`;
    await admin(started, `CREATE DATABASE "${database}"`);

    const uri = new URL(started.getConnectionUri());
    uri.pathname = `/${database}`;
    return {
        getHost: () => started.getHost(),
        getMappedPort: (port) => started.getMappedPort(port),
        getUsername: () => started.getUsername(),
        getPassword: () => started.getPassword(),
        getDatabase: () => database,
        getConnectionUri: () => uri.toString(),
        stop: () => admin(started, `DROP DATABASE "${database}" WITH (FORCE)`),
    };
}

async function admin(
    started: StartedPostgreSqlContainer,
    statement: string,
): Promise<void> {
    const client = new pg.Client({
        connectionString: started.getConnectionUri(),
    });
    await client.connect();
    try {
        await client.query(statement);
    } finally {
        await client.end();
    }
}
