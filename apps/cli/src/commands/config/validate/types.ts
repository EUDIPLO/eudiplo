export type FixedFileResourceDefinition = {
    kind: "file";
    file: string;
    resourceType: string;
    schemaFile: string;
    required: boolean;
    /** Editor (`.vscode/settings.json`) `json.schemas` fileMatch globs generated for this entry. */
    fileMatch: string[];
    /** False for editor-only schemas that are not scanned by the CLI validator. */
    cliValidated?: boolean;
};

export type DirectoryResourceDefinition = {
    kind: "directory";
    subfolder: string;
    resourceType: string;
    schemaFile: string;
    fileMatch: string[];
    cliValidated?: boolean;
};

export type TenantResourceDefinition =
    | FixedFileResourceDefinition
    | DirectoryResourceDefinition;

export interface ValidationIssue {
    file: string;
    path?: string;
    message: string;
    /** The variable of an unresolved `${VAR}` placeholder. */
    variable?: string;
}

export interface TenantValidationResult {
    id: string;
    /**
     * The global kms.json of a configuration folder, checked against the
     * `instance` grants of the secret policy, instead of a tenant folder.
     */
    instance?: boolean;
    valid: boolean;
    files: number;
    errors: ValidationIssue[];
    /** Files that are skipped, such as registrar.json of a retired resource kind. */
    warnings: ValidationIssue[];
    /** Placeholders without a value, when validated with allowUnresolvedPlaceholders. */
    unresolved?: ValidationIssue[];
    resourceCounts: Record<string, number>;
}
