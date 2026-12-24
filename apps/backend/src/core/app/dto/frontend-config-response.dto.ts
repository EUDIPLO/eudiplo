import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { AuthSettings } from "../../../auth/auth-settings.js";
import type { SessionStoreMode } from "../../../session/logging/session-logging-settings.js";

class GrafanaConfigDto {
    @ApiPropertyOptional({
        description: "Base URL of the Grafana instance",
        example: "http://localhost:3001",
    })
    url?: string;

    @ApiProperty({
        description: "UID of the Tempo data source in Grafana",
        example: "tempo",
    })
    tempoUid!: string;

    @ApiProperty({
        description: "UID of the Loki data source in Grafana",
        example: "loki",
    })
    lokiUid!: string;
}

export class FrontendConfigResponseDto {
    @ApiProperty({ description: "Grafana observability configuration" })
    grafana!: GrafanaConfigDto;

    @ApiProperty({
        description: "Active startup configuration import mode",
        enum: ["disabled", "create", "upsert", "replace"],
        example: "upsert",
    })
    configImportMode!: "disabled" | "create" | "upsert" | "replace";

    @ApiProperty({
        description:
            "Public URL of the instance (PUBLIC_URL). Wallets and other verifiers reach the wallet-facing endpoints, such as trust lists, under this URL, which can differ from the URL the client signed in with.",
        example: "https://eudiplo.example.com",
    })
    publicUrl!: string;

    @ApiProperty({
        description:
            "How the management API authenticates: `builtin` issues its own tokens, `keycloak` accepts Keycloak tokens and manages clients and people there, `generic` accepts the tokens of another OpenID Connect provider, which manages clients and people itself.",
        enum: ["builtin", "keycloak", "generic"],
        example: "builtin",
    })
    authMode!: AuthSettings["mode"];

    @ApiProperty({
        description:
            "Which session log entries the backend stores: `off` none, `errors` warnings and errors, `all` every entry, `verbose` every entry with the stack traces of errors. `off` also when `LOG_ENABLE_SESSION_LOGGER` is not `true`.",
        enum: ["off", "errors", "all", "verbose"],
        example: "errors",
    })
    sessionLogStore!: SessionStoreMode;
}
