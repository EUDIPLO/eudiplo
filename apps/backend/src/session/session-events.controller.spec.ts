import { UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";
import { rolesAllow } from "../../test/roles-guard.js";
import type { JwtStrategy } from "../auth/jwt.strategy.js";
import { Role } from "../auth/roles/role.enum.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import { SessionNotFound } from "./application/session-errors.js";
import type { SessionStore } from "./application/session-store.js";
import { SessionEventsController } from "./session-events.controller.js";
import type {
    SessionEventsService,
    SessionStreamAccess,
} from "./session-events.service.js";
import { SessionStreamSlots } from "./session-stream-slots.js";

function createController() {
    const sessions = {
        getForReader: vi.fn().mockResolvedValue({ id: "session-1" }),
    };
    const stream = Symbol("stream");
    const events = { getSessionEvents: vi.fn().mockReturnValue(stream) };
    const slots = new SessionStreamSlots();
    const jwtStrategy = { validate: vi.fn() };
    const controller = new SessionEventsController(
        events as unknown as SessionEventsService,
        sessions as unknown as SessionStore,
        slots,
        jwtStrategy as unknown as JwtStrategy,
        new Reflector(),
    );
    return { controller, sessions, events, stream, slots, jwtStrategy };
}

const token = (roles: Role[]) =>
    ({
        entity: { id: "tenant-1" },
        roles,
        claims,
    }) as unknown as TokenPayload;

const claims = { sub: "client-1", exp: 1_900_000_000 };
const signal = () => new AbortController().signal;

describe("SessionEventsController", () => {
    it("needs issuance:offer, presentation:request or sessions:read, like reading the session", () => {
        const allows = (roles: Role[]) =>
            rolesAllow(
                SessionEventsController,
                "subscribeToSessionEvents",
                roles,
            );
        expect(allows([Role.IssuanceOffer])).toBe(true);
        expect(allows([Role.PresentationRequest])).toBe(true);
        expect(allows([Role.SessionsRead])).toBe(true);
        // issuance:manage implies issuance:offer.
        expect(allows([Role.Issuances])).toBe(true);
        expect(allows([Role.IssuanceRead])).toBe(false);
        expect(allows([Role.CredentialStatus])).toBe(false);
        expect(allows([Role.Clients])).toBe(false);
        expect(allows([])).toBe(false);
    });

    it.each([
        [[Role.PresentationRequest], "presentation", []],
        [[Role.IssuanceOffer], "issuance", []],
        [[Role.IssuanceOffer, Role.PresentationRequest], undefined, []],
        [[Role.SessionsRead], undefined, ["issuance", "presentation"]],
        [[Role.SessionsRead, Role.IssuanceOffer], undefined, ["presentation"]],
    ])(
        "streams only sessions a client with %j may read (%s)",
        async (roles, scope, hideOpen) => {
            const { controller, sessions, events, stream } = createController();

            await expect(
                controller.subscribeToSessionEvents(
                    "session-1",
                    token(roles),
                    signal(),
                ),
            ).resolves.toBe(stream);
            expect(sessions.getForReader).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "session-1",
                scope,
                hideOpen,
                {},
            );
            expect(events.getSessionEvents).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "session-1",
                {
                    expiresAt: 1_900_000_000_000,
                    isAllowed: expect.any(Function),
                },
            );
        },
    );

    it("does not subscribe to a session outside the scope", async () => {
        const { controller, sessions, events } = createController();
        sessions.getForReader.mockRejectedValue(new SessionNotFound());

        await expect(
            controller.subscribeToSessionEvents(
                "session-1",
                token([Role.PresentationRequest]),
                signal(),
            ),
        ).rejects.toBeInstanceOf(SessionNotFound);
        expect(events.getSessionEvents).not.toHaveBeenCalled();
    });

    it("streams only sessions within the client's configuration limits", async () => {
        const { controller, sessions } = createController();
        const caller = {
            ...token([Role.PresentationRequest]),
            client: {
                clientId: "client-1",
                allowedPresentationConfigs: ["pid"],
            },
        } as unknown as TokenPayload;

        await controller.subscribeToSessionEvents(
            "session-1",
            caller,
            signal(),
        );

        expect(sessions.getForReader).toHaveBeenCalledExactlyOnceWith(
            "tenant-1",
            "session-1",
            "presentation",
            [],
            { presentation: ["pid"], issuance: undefined },
        );
    });

    it("refuses a token without expiry", async () => {
        const { controller, events } = createController();
        const caller = { ...token([Role.IssuanceOffer]), claims: {} };

        await expect(
            controller.subscribeToSessionEvents(
                "session-1",
                caller as unknown as TokenPayload,
                signal(),
            ),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(events.getSessionEvents).not.toHaveBeenCalled();
    });

    it("takes a slot before the session is read and until the signal aborts", async () => {
        const { controller, sessions, slots } = createController();
        const take = vi.spyOn(slots, "take");
        const caller = token([Role.IssuanceOffer]);
        const streamSignal = signal();

        const pending = controller.subscribeToSessionEvents(
            "session-1",
            caller,
            streamSignal,
        );

        expect(take).toHaveBeenCalledExactlyOnceWith(caller, streamSignal);
        expect(take.mock.invocationCallOrder[0]).toBeLessThan(
            sessions.getForReader.mock.invocationCallOrder[0],
        );
        await pending;
    });

    describe("while the stream is open", () => {
        async function open() {
            const parts = createController();
            await parts.controller.subscribeToSessionEvents(
                "session-1",
                token([Role.IssuanceOffer]),
                signal(),
            );
            const access: SessionStreamAccess =
                parts.events.getSessionEvents.mock.calls[0][2];
            return { ...parts, access };
        }

        it("allows a token that would still open the stream", async () => {
            const { access, jwtStrategy, sessions } = await open();
            jwtStrategy.validate.mockResolvedValue({
                ...token([Role.IssuanceOffer]),
                client: { allowedIssuanceConfigs: ["pid"] },
            });

            await expect(access.isAllowed()).resolves.toBe(true);
            expect(jwtStrategy.validate).toHaveBeenCalledWith(claims);
            // With the limits the client has now.
            expect(sessions.getForReader).toHaveBeenLastCalledWith(
                "tenant-1",
                "session-1",
                "issuance",
                [],
                { issuance: ["pid"], presentation: undefined },
            );
        });

        it("refuses the token of a deleted client", async () => {
            const { access, jwtStrategy } = await open();
            jwtStrategy.validate.mockRejectedValue(new UnauthorizedException());

            await expect(access.isAllowed()).resolves.toBe(false);
        });

        it("refuses a client that lost its session roles", async () => {
            const { access, jwtStrategy } = await open();
            jwtStrategy.validate.mockResolvedValue(token([Role.Clients]));

            await expect(access.isAllowed()).resolves.toBe(false);
        });

        it("refuses a token whose tenant is gone", async () => {
            const { access, jwtStrategy } = await open();
            jwtStrategy.validate.mockResolvedValue({
                ...token([Role.IssuanceOffer]),
                entity: undefined,
            });

            await expect(access.isAllowed()).resolves.toBe(false);
        });

        it("refuses a client whose roles or limits no longer cover the session", async () => {
            const { access, jwtStrategy, sessions } = await open();
            jwtStrategy.validate.mockResolvedValue(
                token([Role.PresentationRequest]),
            );
            sessions.getForReader.mockRejectedValue(new SessionNotFound());

            await expect(access.isAllowed()).resolves.toBe(false);
        });

        it("passes on an error that says nothing about the access", async () => {
            const { access, jwtStrategy } = await open();
            jwtStrategy.validate.mockRejectedValue(new Error("no database"));

            await expect(access.isAllowed()).rejects.toThrow("no database");
        });
    });
});
