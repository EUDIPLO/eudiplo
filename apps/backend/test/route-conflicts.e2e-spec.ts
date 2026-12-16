import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module.js";
import {
    GLOBAL_PREFIX_EXCLUSIONS,
    ROUTE_CONFLICT_POLICY,
} from "../src/main.helpers.js";
import {
    isUnreachable,
    parseRouteShadow,
    type RouteShadow,
} from "./shared/route-shadows.js";

describe("Route conflicts", () => {
    let app: INestApplication;
    const shadows: RouteShadow[] = [];

    beforeAll(async () => {
        const capture = (message: unknown) => {
            const shadow = parseRouteShadow(String(message));
            if (shadow) shadows.push(shadow);
        };
        const logger: LoggerService = {
            log: () => undefined,
            // A failing start keeps its reason.
            error: (message, ...rest) => console.error(message, ...rest),
            warn: capture,
        };
        const moduleFixture = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        // As in bootstrap.ts, with overlapping routes reported, not ignored.
        app = moduleFixture.createNestApplication({
            logger,
            routeConflictPolicy: { ...ROUTE_CONFLICT_POLICY, shadow: "warn" },
        });
        app.setGlobalPrefix("api", { exclude: GLOBAL_PREFIX_EXCLUSIONS });
        await app.init();
    });

    afterAll(async () => {
        await app?.close();
    });

    it("finds the intended overlaps, so the check is running", () => {
        expect(shadows).toContainEqual({
            method: "GET",
            shadowed: "/api/key-chain/:id",
            winner: "/api/key-chain/providers",
        });
    });

    it("leaves no route unreachable behind another one", () => {
        expect(shadows.filter(isUnreachable)).toEqual([]);
    });
});
