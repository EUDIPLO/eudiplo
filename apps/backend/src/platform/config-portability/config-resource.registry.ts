import {
    CONFIG_FORMATS,
    schemaUrl,
} from "@eudiplo/config-format/config-format.js";
import { Injectable } from "@nestjs/common";
import { KMS_SECRET_PATHS } from "../../crypto/key/schemas/kms-config.schema.js";
import type { ConfigResourceKind } from "./config-resource.types.js";

interface ConfigResourceBase {
    kind: ConfigResourceKind;
    slug: string;
    currentVersion: number;
    importPhase: number;
    dependsOn: ConfigResourceKind[];
    singletonId?: string;
    sensitivePaths: string[];
}

/**
 * Where a resource's documents go in a bundle: one fixed `bundlePath`, or one
 * file per resource in `directory`, the directory of its files in a tenant
 * folder too. Every kind has exactly one of them.
 */
type ConfigResourceLocation =
    | { bundlePath: string; directory?: never }
    | { directory: string; bundlePath?: never };

export type ConfigResourceDefinition = ConfigResourceBase &
    ConfigResourceLocation;

const DEFINITIONS: (Omit<ConfigResourceBase, "slug" | "currentVersion"> &
    ConfigResourceLocation)[] = [
    {
        kind: "Tenant",
        importPhase: 0,
        dependsOn: [],
        bundlePath: "info.json",
        singletonId: "tenant",
        sensitivePaths: ["statusListPublication.secretAccessKey"],
    },
    {
        kind: "Client",
        importPhase: 30,
        dependsOn: ["Tenant"],
        directory: "clients",
        sensitivePaths: ["secret"],
    },
    {
        kind: "KmsConfig",
        importPhase: 10,
        dependsOn: ["Tenant"],
        bundlePath: "kms.json",
        singletonId: "kms",
        sensitivePaths: [...KMS_SECRET_PATHS],
    },
    {
        kind: "KeyChain",
        importPhase: 20,
        dependsOn: ["Tenant", "KmsConfig"],
        directory: "key-chains",
        sensitivePaths: ["keySource.jwk", "keySource.activeJwk"],
    },
    {
        kind: "KeyChainDefaults",
        importPhase: 25,
        dependsOn: ["Tenant", "KeyChain"],
        bundlePath: "key-chain-defaults.json",
        singletonId: "defaults",
        sensitivePaths: [],
    },
    {
        kind: "IssuanceConfig",
        importPhase: 70,
        dependsOn: [
            "Tenant",
            "KeyChain",
            "AttributeProvider",
            "WebhookEndpoint",
            "FederationTrustAnchor",
        ],
        bundlePath: "issuance/config.json",
        singletonId: "issuance",
        sensitivePaths: ["authorizationServers.*.upstream.clientSecret"],
    },
    {
        kind: "CredentialConfig",
        importPhase: 80,
        dependsOn: [
            "Tenant",
            "KeyChain",
            "AttributeProvider",
            "WebhookEndpoint",
            "IssuancePolicy",
        ],
        directory: "issuance/credentials",
        sensitivePaths: [],
    },
    {
        kind: "PresentationConfig",
        importPhase: 100,
        dependsOn: [
            "Tenant",
            "KeyChain",
            "WebhookEndpoint",
            "TrustList",
            "FederationTrustAnchor",
        ],
        directory: "presentation",
        sensitivePaths: [],
    },
    {
        // Before the kinds whose fields name a secret, KmsConfig among them.
        kind: "Secret",
        importPhase: 5,
        dependsOn: ["Tenant"],
        directory: "secrets",
        sensitivePaths: ["source.value"],
    },
    {
        kind: "AttributeProvider",
        importPhase: 50,
        dependsOn: ["Tenant"],
        directory: "attribute-providers",
        sensitivePaths: ["auth.config.value"],
    },
    {
        kind: "WebhookEndpoint",
        importPhase: 60,
        dependsOn: ["Tenant"],
        directory: "webhook-endpoints",
        sensitivePaths: ["auth.config.value"],
    },
    {
        kind: "FederationTrustAnchor",
        importPhase: 65,
        dependsOn: ["Tenant"],
        directory: "federation-trust-anchors",
        sensitivePaths: [],
    },
    {
        // Before the issuance configuration and the credential
        // configurations, which are checked against the policies they meet.
        kind: "IssuancePolicy",
        importPhase: 68,
        dependsOn: ["Tenant"],
        directory: "issuance/policies",
        sensitivePaths: [],
    },
    {
        kind: "TrustList",
        importPhase: 90,
        dependsOn: ["Tenant", "KeyChain"],
        directory: "trust-lists",
        sensitivePaths: [],
    },
    {
        kind: "StatusList",
        importPhase: 110,
        dependsOn: ["Tenant", "KeyChain", "CredentialConfig"],
        directory: "issuance/status-lists",
        sensitivePaths: [],
    },
];

@Injectable()
export class ConfigResourceRegistry {
    private readonly byKind = new Map(
        DEFINITIONS.map((definition) => [definition.kind, definition]),
    );

    list(): readonly ConfigResourceDefinition[] {
        return DEFINITIONS.map((definition) => this.get(definition.kind));
    }

    get(kind: ConfigResourceKind): ConfigResourceDefinition {
        const definition = this.byKind.get(kind);
        if (!definition) {
            throw new Error(`Unsupported configuration resource kind: ${kind}`);
        }
        return {
            ...definition,
            slug: CONFIG_FORMATS[kind].slug,
            currentVersion: CONFIG_FORMATS[kind].version,
        };
    }

    schemaUrl(kind: ConfigResourceKind, version?: number): string {
        return schemaUrl(kind, version);
    }

    inferKind(resourceType: string): ConfigResourceKind | undefined {
        const normalized = resourceType.toLowerCase().replaceAll(/[^a-z]/g, "");
        return DEFINITIONS.find((definition) => {
            const kind = definition.kind.toLowerCase();
            const slug = CONFIG_FORMATS[definition.kind].slug.replaceAll(
                "-",
                "",
            );
            return (
                normalized === kind ||
                normalized === slug ||
                normalized === `${slug}s` ||
                normalized === `${slug}config`
            );
        })?.kind;
    }
}
