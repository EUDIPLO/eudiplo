import { z } from "zod";
import { SecretPolicyError } from "./secret-policy.js";
import { vaultAddressProblem } from "./secret-sources.js";

/**
 * The Vault server of the instance. Its credentials are environment
 * variables, so the file holds no secret.
 */
const vaultSourceSchema = z
    .object({
        address: z.string().min(1),
        auth: z.discriminatedUnion("method", [
            z.object({ method: z.literal("token") }).strict(),
            z
                .object({
                    method: z.literal("approle"),
                    mount: z.string().min(1).optional(),
                })
                .strict(),
        ]),
        mounts: z
            .record(
                z.string().regex(/^[A-Za-z0-9._-]+$/),
                z
                    .object({ version: z.union([z.literal(1), z.literal(2)]) })
                    .strict(),
            )
            .refine((mounts) => Object.keys(mounts).length > 0, {
                message: "list at least one KV mount",
            }),
        namespace: z.string().min(1).optional(),
        allowHttp: z.boolean().optional(),
    })
    .strict();

const policyFileSchema = z
    .object({
        sources: z
            .object({ vault: vaultSourceSchema.optional() })
            .strict()
            .optional(),
        templates: z
            .never({
                error: "templates.tenant was removed: the files of a tenant folder may name PUBLIC_URL and the variables starting with EUDIPLO_<TENANT>__ without a grant; rename the variables and remove templates",
            })
            .optional(),
    })
    .passthrough();

/** The settings of the Vault source in `sources.vault`. */
export type VaultSourceSettings = z.infer<typeof vaultSourceSchema>;

/** A secret policy file, split into its parts. */
export interface SecretPolicyFileContent {
    /** `sources.vault`, when the instance reads references from Vault. */
    vault?: VaultSourceSettings;
    /**
     * The grants (`instance`, `tenants`, `$schema`), for
     * `SecretPolicy.create`, which checks them.
     */
    grants: Record<string, unknown>;
}

/**
 * Reads the text of a secret policy file (`secret-policy.json` in
 * CONFIG_FOLDER): its sources and grants. The grants are checked
 * by `SecretPolicy.create`, which needs the sources.
 *
 * @throws SecretPolicyError naming every problem of the file's structure.
 * Messages never quote the file's text.
 */
export function parseSecretPolicyFile(text: string): SecretPolicyFileContent {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new SecretPolicyError(["the file is no valid JSON"]);
    }
    const parsed = policyFileSchema.safeParse(json);
    if (!parsed.success) {
        throw new SecretPolicyError(
            parsed.error.issues.map(
                (issue) =>
                    `${issue.path.join(".") || "(root)"}: ${issue.message}`,
            ),
        );
    }
    const { sources, templates: _removed, ...grants } = parsed.data;
    const vault = sources?.vault;
    if (vault) {
        const problem = vaultAddressProblem(vault.address, vault.allowHttp);
        if (problem)
            throw new SecretPolicyError([`sources.vault.address: ${problem}`]);
    }
    return {
        ...(vault ? { vault } : {}),
        grants,
    };
}
