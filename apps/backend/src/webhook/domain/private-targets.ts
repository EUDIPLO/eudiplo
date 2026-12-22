import { BlockList, isIP } from "node:net";
import { carriesIpv4, isInRanges, isNonPublicIp } from "./non-public-ip.js";

/**
 * Where a listed host name may point: private and loopback addresses. The
 * other non-public ranges, such as link-local, must be listed as addresses.
 */
const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4"); // NOSONAR: private range
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4"); // NOSONAR: private range
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4"); // NOSONAR: private range
PRIVATE.addSubnet("127.0.0.0", 8, "ipv4"); // NOSONAR: loopback
PRIVATE.addAddress("::1", "ipv6"); // NOSONAR: loopback
PRIVATE.addSubnet("fc00::", 7, "ipv6"); // NOSONAR: unique local range

/**
 * Unique local addresses where clouds serve instance metadata and
 * credentials, so a listed host name does not cover them.
 */
const METADATA = new BlockList();
METADATA.addSubnet("fd00:ec2::", 32, "ipv6"); // NOSONAR: blocked, AWS
METADATA.addAddress("fd00:c1::a9fe:a9fe", "ipv6"); // NOSONAR: blocked, Oracle Cloud
METADATA.addAddress("fd00:42::42", "ipv6"); // NOSONAR: blocked, Scaleway
METADATA.addAddress("fd20:ce::254", "ipv6"); // NOSONAR: blocked, Google Cloud

/** One DNS label; underscores occur in names inside clusters. */
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** An entry of `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS` that is neither a host name nor an address range. */
export class InvalidPrivateTarget extends Error {}

/**
 * The non-public targets the operator allows: host names, each with its
 * subdomains, and IP addresses or CIDR ranges.
 */
export class PrivateTargets {
    private constructor(
        private readonly hosts: readonly string[],
        private readonly ranges: BlockList,
    ) {}

    /**
     * @param list comma-separated host names, IP addresses and CIDR ranges
     * @throws InvalidPrivateTarget naming the entry that is none of these
     */
    static parse(list: string | undefined): PrivateTargets {
        const hosts: string[] = [];
        const ranges = new BlockList();
        for (const raw of (list ?? "").split(",")) {
            const entry = raw.trim().toLowerCase();
            if (!entry) continue;
            if (addRange(ranges, entry)) continue;
            // An all-numeric last label is a mistyped address, not a name.
            const labels = entry.split(".");
            if (
                !labels.every((label) => LABEL.test(label)) ||
                /^\d+$/.test(labels[labels.length - 1])
            )
                throw new InvalidPrivateTarget(
                    `"${entry}" is not a host name, an IP address or a CIDR range`,
                );
            hosts.push(entry);
        }
        return new PrivateTargets(hosts, ranges);
    }

    /** Whether the host name, or a parent domain of it, is listed. */
    allowsHost(hostname: string): boolean {
        return isListedHost(hostname.toLowerCase(), this.hosts);
    }

    /**
     * Whether a request to `hostname` may connect to `address`. For a URL
     * with an address literal, both are the literal.
     */
    allowsAddress(hostname: string, address: string): boolean {
        if (!isNonPublicIp(address)) return true;
        if (isIP(address) === 0) return false;
        if (isInRanges(this.ranges, address)) return true;
        return (
            this.allowsHost(hostname) &&
            isInRanges(PRIVATE, address) &&
            !isInRanges(METADATA, address)
        );
    }
}

/** Whether the host name, or a parent domain of it, is one of the entries. */
export function isListedHost(
    hostname: string,
    entries: readonly string[],
): boolean {
    return entries.some(
        (entry) => hostname === entry || hostname.endsWith(`.${entry}`),
    );
}

/**
 * Adds an address or CIDR range; false when the entry is neither. An IPv6
 * form of an IPv4 address is refused: such addresses are compared as IPv4,
 * so the entry would never match.
 */
function addRange(ranges: BlockList, entry: string): boolean {
    const [address, prefix, ...rest] = entry.split("/");
    const version = isIP(address);
    if (version === 0 || address.includes("%") || rest.length > 0) return false;
    if (carriesIpv4(address)) return false;
    const bits = version === 4 ? 32 : 128;
    if (prefix !== undefined && !/^\d{1,3}$/.test(prefix)) return false;
    const length = prefix === undefined ? bits : Number(prefix);
    if (length > bits) return false;
    ranges.addSubnet(address, length, version === 4 ? "ipv4" : "ipv6");
    return true;
}
