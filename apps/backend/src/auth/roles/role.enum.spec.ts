import { describe, expect, it } from "vitest";
import { allRoles, effectiveRoles, impliedRoles, Role } from "./role.enum.js";

describe("effectiveRoles", () => {
    it("adds the implied roles transitively", () => {
        expect(effectiveRoles([Role.Issuances]).sort()).toEqual(
            [
                Role.Issuances,
                Role.IssuanceOffer,
                Role.IssuanceRead,
                Role.CredentialStatus,
            ].sort(),
        );
        expect(effectiveRoles([Role.Presentations]).sort()).toEqual(
            [
                Role.Presentations,
                Role.PresentationRequest,
                Role.PresentationRead,
            ].sort(),
        );
        expect(effectiveRoles([Role.KeysExport]).sort()).toEqual(
            [Role.KeysExport, Role.Keys, Role.Kms].sort(),
        );
    });

    it("keeps kms:manage apart from the key export, but not from the key chains", () => {
        // Whoever sets the KMS providers decides where keys are held, so the
        // role includes key management; it exports no private key.
        expect(effectiveRoles([Role.Kms]).sort()).toEqual(
            [Role.Kms, Role.Keys].sort(),
        );
        expect(effectiveRoles([Role.Keys])).not.toContain(Role.Kms);
        // keys:export guarded the settings before kms:manage existed.
        expect(effectiveRoles([Role.KeysExport])).toContain(Role.Kms);
        expect(effectiveRoles([Role.TenantAdmin])).toContain(Role.Kms);
    });

    it("keeps issuance:approve apart from the roles that create offers", () => {
        expect(effectiveRoles([Role.Issuances])).not.toContain(
            Role.IssuanceApprove,
        );
        expect(effectiveRoles([Role.IssuanceOffer])).not.toContain(
            Role.IssuanceApprove,
        );
        expect(effectiveRoles([Role.IssuanceApprove]).sort()).toEqual(
            [Role.IssuanceApprove, Role.IssuanceRead].sort(),
        );
    });

    it("gives tenant:admin every role except tenants:manage", () => {
        expect(effectiveRoles([Role.TenantAdmin]).sort()).toEqual(
            allRoles.filter((role) => role !== Role.Tenants).sort(),
        );
    });

    it("gives tenants:manage every role", () => {
        expect(effectiveRoles([Role.Tenants]).sort()).toEqual(
            [...allRoles].sort(),
        );
    });

    it("keeps names that are no EUDIPLO role and adds nothing for them", () => {
        expect(
            effectiveRoles(["offline_access", Role.AuditRead]).sort(),
        ).toEqual(["offline_access", Role.AuditRead].sort());
    });

    it("implies only known roles and never a reserved one below tenant:admin", () => {
        for (const [role, implied] of Object.entries(impliedRoles)) {
            for (const name of implied) expect(allRoles).toContain(name);
            if (role !== Role.Tenants) {
                expect(effectiveRoles([role])).not.toContain(Role.Tenants);
            }
        }
    });

    it("has an entry for exactly the EUDIPLO roles", () => {
        expect(Object.keys(impliedRoles).sort()).toEqual([...allRoles].sort());
    });

    it("adds nothing for names that are object keys", () => {
        expect(
            effectiveRoles(["constructor", "__proto__", "toString"]),
        ).toEqual(
            expect.arrayContaining(["constructor", "__proto__", "toString"]),
        );
        expect(effectiveRoles(["constructor"])).toHaveLength(1);
    });
});
