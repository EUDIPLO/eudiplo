import { describe, expect, it, vi } from "vitest";
import { effectiveRoles, Role } from "../../../../auth/roles/role.enum.js";
import { sidesManagedBy } from "../../../../auth/roles/shared-resource-access.js";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import { ConflictError } from "../../../../shared/domain/conflict-error.js";
import type { RecordedSide } from "../ports/webhook-endpoint-side-log.js";
import {
    WebhookEndpointKeptForOtherSide,
    WebhookEndpointSides,
} from "./webhook-endpoint-sides.js";

const offerClient = { type: "client" as const, id: "offers" };
const renewal = { type: "system" as const, display: "Refresh token renewal" };

/**
 * The tenant's endpoint `hook` with these recorded sides, or none at all.
 * The store adds a side only next to the sides the caller decided on, as
 * the repository does.
 */
function fixture(recorded?: ConfigurationSide[]) {
    const state = { sides: recorded };
    /** Runs once between a read and the write that follows it. */
    const meanwhile: Array<() => void> = [];
    const endpoints = {
        findForTenant: vi.fn(async (_tenantId: string, id: string) =>
            state.sides && id === "hook"
                ? {
                      id,
                      tenantId: "t",
                      name: "Hook",
                      url: "https://receiver.example",
                      auth: { type: "none" as const },
                      sides: [...state.sides],
                  }
                : null,
        ),
        addSide: vi.fn(
            async (
                _tenantId: string,
                _id: string,
                side: ConfigurationSide,
                onto: readonly ConfigurationSide[],
            ) => {
                meanwhile.shift()?.();
                if (
                    !state.sides ||
                    state.sides.length !== onto.length ||
                    state.sides.some((one) => !onto.includes(one))
                )
                    return undefined;
                state.sides = [...state.sides, side].sort((a, b) =>
                    a.localeCompare(b),
                );
                return [...state.sides];
            },
        ),
    };
    const log: RecordedSide[] = [];
    const sides = new WebhookEndpointSides(endpoints, {
        sideRecorded: async (record) => void log.push(record),
    });
    return {
        state,
        meanwhile,
        endpoints,
        log,
        /** What a credential offer and a refresh ask for the issuance side. */
        issuance: {
            claimForOffer: (roles: readonly string[] | undefined) =>
                sides.claim("t", "hook", "issuance", {
                    manages: sidesManagedBy(roles),
                    actor: offerClient,
                    requestId: "request-1",
                }),
            usableForRenewal: () =>
                sides.claimUnrecorded("t", "hook", "issuance", renewal),
        },
    };
}

describe("WebhookEndpointSides", () => {
    describe("an offer that names an endpoint", () => {
        it("records the issuance side on an endpoint without a side, whatever the roles of its creator, and logs who did", async () => {
            const { state, log, issuance } = fixture([]);

            await issuance.claimForOffer([Role.IssuanceOffer]);

            expect(state.sides).toEqual(["issuance"]);
            expect(log).toEqual([
                {
                    tenantId: "t",
                    endpointId: "hook",
                    before: [],
                    after: ["issuance"],
                    actor: offerClient,
                    requestId: "request-1",
                },
            ]);
        });

        it.each([
            [["issuance"]],
            [["issuance", "presentation"]],
        ] as ConfigurationSide[][][])(
            "writes nothing when the endpoint is recorded for %j",
            async (recorded) => {
                const { endpoints, log, issuance } = fixture(recorded);

                await issuance.claimForOffer([Role.IssuanceOffer]);

                expect(endpoints.addSide).not.toHaveBeenCalled();
                expect(log).toEqual([]);
            },
        );

        it.each([
            ["issuance:offer", [Role.IssuanceOffer]],
            ["issuance:manage", effectiveRoles([Role.Issuances])],
            ["no role", undefined],
        ])(
            "refuses an endpoint of the presentation side alone with %s, and records nothing",
            async (_name, roles) => {
                const { endpoints, log, issuance } = fixture(["presentation"]);

                const refused = await issuance
                    .claimForOffer(roles)
                    .catch((error: unknown) => error);

                expect(refused).toBeInstanceOf(WebhookEndpointKeptForOtherSide);
                expect(refused).toMatchObject({
                    endpointId: "hook",
                    side: "presentation",
                });
                expect(endpoints.addSide).not.toHaveBeenCalled();
                expect(log).toEqual([]);
            },
        );

        it.each([
            ["both manage roles", [Role.IssuanceOffer, Role.Presentations]],
            ["tenant:admin", effectiveRoles([Role.TenantAdmin])],
        ])(
            "adds the issuance side to an endpoint of the presentation side with %s",
            async (_name, roles) => {
                const { state, log, issuance } = fixture(["presentation"]);

                await issuance.claimForOffer(roles);

                expect(state.sides).toEqual(["issuance", "presentation"]);
                expect(log).toMatchObject([
                    {
                        before: ["presentation"],
                        after: ["issuance", "presentation"],
                    },
                ]);
            },
        );

        it("leaves an endpoint the tenant does not have to the offer, as before", async () => {
            const { endpoints, issuance } = fixture();

            await expect(
                issuance.claimForOffer([Role.IssuanceOffer]),
            ).resolves.toBeUndefined();
            expect(endpoints.addSide).not.toHaveBeenCalled();
        });

        it("decides again when the presentation side created the endpoint anew before the side was written", async () => {
            const { state, meanwhile, log, issuance } = fixture([]);
            // Deleted and created again by a presentation manager, after
            // the offer read an endpoint without a side.
            meanwhile.push(() => {
                state.sides = ["presentation"];
            });

            await expect(
                issuance.claimForOffer([Role.IssuanceOffer]),
            ).rejects.toBeInstanceOf(WebhookEndpointKeptForOtherSide);

            expect(state.sides).toEqual(["presentation"]);
            expect(log).toEqual([]);
        });

        it("records nothing twice when another offer recorded the side first", async () => {
            const { state, meanwhile, log, issuance } = fixture([]);
            meanwhile.push(() => {
                state.sides = ["issuance"];
            });

            await issuance.claimForOffer([Role.IssuanceOffer]);

            expect(state.sides).toEqual(["issuance"]);
            expect(log).toEqual([]);
        });

        it("gives up when the endpoint changes every time", async () => {
            const { state, meanwhile, issuance } = fixture([]);
            const flip = () => {
                state.sides = state.sides?.length ? [] : ["presentation"];
            };
            // Read without a side, written onto a presentation endpoint,
            // and the other way round.
            meanwhile.push(flip, flip, flip);

            const failed = issuance.claimForOffer(
                effectiveRoles([Role.TenantAdmin]),
            );
            // Answered as 409: the request can be sent again.
            await expect(failed).rejects.toBeInstanceOf(ConflictError);
            await expect(failed).rejects.toThrow(
                'Webhook endpoint "hook" changed 3 times while the issuance side was recorded on it',
            );
        });
    });

    describe("the renewal of a refresh token that names an endpoint", () => {
        it("records the issuance side on an endpoint without a side: one named before sides were recorded", async () => {
            const { state, log, issuance } = fixture([]);

            await expect(issuance.usableForRenewal()).resolves.toBe(true);

            expect(state.sides).toEqual(["issuance"]);
            expect(log).toEqual([
                {
                    tenantId: "t",
                    endpointId: "hook",
                    before: [],
                    after: ["issuance"],
                    actor: renewal,
                },
            ]);
        });

        it.each([
            [["issuance"]],
            [["issuance", "presentation"]],
        ] as ConfigurationSide[][][])(
            "uses an endpoint recorded for %j without writing",
            async (recorded) => {
                const { endpoints, issuance } = fixture(recorded);

                await expect(issuance.usableForRenewal()).resolves.toBe(true);
                expect(endpoints.addSide).not.toHaveBeenCalled();
            },
        );

        it("does not use an endpoint of the presentation side alone, and leaves it as it is", async () => {
            const { endpoints, log, issuance } = fixture(["presentation"]);

            await expect(issuance.usableForRenewal()).resolves.toBe(false);
            expect(endpoints.addSide).not.toHaveBeenCalled();
            expect(log).toEqual([]);
        });

        it("does not use an endpoint the presentation side created anew before the side was written", async () => {
            const { state, meanwhile, issuance } = fixture([]);
            meanwhile.push(() => {
                state.sides = ["presentation"];
            });

            await expect(issuance.usableForRenewal()).resolves.toBe(false);
            expect(state.sides).toEqual(["presentation"]);
        });

        it("does not use an endpoint that changes every time it is decided", async () => {
            const { state, endpoints, log, issuance } = fixture([]);
            // Each write finds other sides than the ones read. Nobody can
            // send the refresh again, so it goes on without the endpoint.
            endpoints.addSide.mockResolvedValue(undefined);

            const usable = await issuance.usableForRenewal();

            expect(usable).toBe(false);
            expect(endpoints.addSide).toHaveBeenCalledTimes(3);
            expect(state.sides).toEqual([]);
            expect(log).toEqual([]);
        });

        it("keeps the ID of an endpoint the tenant does not have on the session, as before", async () => {
            const { endpoints, issuance } = fixture();

            await expect(issuance.usableForRenewal()).resolves.toBe(true);
            expect(endpoints.addSide).not.toHaveBeenCalled();
        });
    });
});
