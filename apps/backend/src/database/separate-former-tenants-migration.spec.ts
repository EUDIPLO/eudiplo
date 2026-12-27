import { DataSource } from "typeorm";
import {
    separateFormerTenantsContract,
    separateFormerTenantsEntities,
} from "../../test/persistence/separate-former-tenants.contract.js";

separateFormerTenantsContract(() =>
    new DataSource({
        type: "better-sqlite3",
        database: ":memory:",
        entities: separateFormerTenantsEntities,
        synchronize: true,
    }).initialize(),
);
