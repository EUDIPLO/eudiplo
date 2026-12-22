import { describe, expect, it } from "vitest";
import { InvalidPrivateTarget, PrivateTargets } from "./private-targets.js";

describe("PrivateTargets", () => {
    const targets = PrivateTargets.parse(
        " attributes.svc.cluster.local, 10.20.0.0/16,192.168.1.5,fd00:1::/32,fd00:3::5 ,",
    );

    it.each([
        ["other.example", "93.184.216.34", true], // public, never restricted
        ["other.example", "10.20.3.4", true], // in a listed range
        ["other.example", "::ffff:10.20.3.4", true], // routed to it
        ["other.example", "64:ff9b::a14:304", true],
        ["other.example", "10.21.0.1", false],
        ["other.example", "192.168.1.5", true], // a single address
        ["other.example", "192.168.1.6", false],
        ["other.example", "fd00:1::9", true],
        ["other.example", "fd00:2::9", false],
        ["other.example", "fd00:3::5", true], // a single address
        ["other.example", "fd00:3::6", false],
        ["attributes.svc.cluster.local", "172.16.0.9", true], // by name
        ["attributes.svc.cluster.local", "127.0.0.1", true],
        ["attributes.svc.cluster.local", "fd12::9", true],
        ["a.Attributes.svc.cluster.local", "172.16.0.9", true],
        ["evil-attributes.svc.cluster.local", "172.16.0.9", false],
        // Cloud metadata needs an entry of its own.
        ["attributes.svc.cluster.local", "169.254.169.254", false],
        ["attributes.svc.cluster.local", "::ffff:169.254.169.254", false],
        ["attributes.svc.cluster.local", "fe80::1%eth0", false],
        ["attributes.svc.cluster.local", "fd00:ec2::254", false],
        ["attributes.svc.cluster.local", "fd00:ec2::23", false],
        ["attributes.svc.cluster.local", "fd00:c1::a9fe:a9fe", false],
        ["attributes.svc.cluster.local", "fd00:42::42", false],
        ["attributes.svc.cluster.local", "fd20:ce::254", false],
        ["attributes.svc.cluster.local", "100.100.100.200", false],
        ["attributes.svc.cluster.local", "::ffff:0:a9fe:a9fe", false],
        ["attributes.svc.cluster.local", "not-an-ip", false],
    ])("%s at %s: %s", (host, address, allowed) => {
        expect(targets.allowsAddress(host, address)).toBe(allowed);
    });

    it("allows link-local addresses listed as such", () => {
        expect(
            PrivateTargets.parse("169.254.10.0/24").allowsAddress(
                "x.example",
                "169.254.10.1",
            ),
        ).toBe(true);
    });

    it("allows nothing private without entries", () => {
        for (const list of [undefined, "", " , "])
            expect(
                PrivateTargets.parse(list).allowsAddress("x", "10.0.0.1"),
            ).toBe(false);
    });

    it.each([
        "10.0.0.0/33",
        "fd00::/129",
        "::ffff:10.0.0.0/104",
        "64:ff9b::a00:0/104",
        "10.0.0.0/",
        "10.0.0.0/8/8",
        "10.0.0",
        "300.1.1.1",
        "https://attributes.internal",
        "attributes.internal:8080",
        "*.internal",
        "fe80::1%eth0",
        "a b",
    ])("refuses the entry %s", (entry) => {
        expect(() => PrivateTargets.parse(entry)).toThrow(InvalidPrivateTarget);
    });
});
