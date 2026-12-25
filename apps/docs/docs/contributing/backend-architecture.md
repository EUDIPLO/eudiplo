---
title: Backend Architecture
---

# Backend architecture

This page says where backend code goes, which boundaries the tests enforce, and how to add an endpoint, a migration, an environment variable or an adapter. The rules for each role (what controllers, use cases, ports and adapters may and may not do, forbidden dependencies) are in [`.github/instructions/backend-architecture.instructions.md`](https://github.com/EUDIPLO/eudiplo/blob/main/.github/instructions/backend-architecture.instructions.md). Migration status, known debt and the next slices are in the [refactoring plan](https://github.com/EUDIPLO/eudiplo/blob/main/apps/backend/docs/refactoring-plan.md); it is not an instruction to execute tasks automatically.

EUDIPLO's backend is a NestJS modular monolith that is migrating incrementally toward ports and adapters. Apply the boundaries to new or explicitly migrated code. Preserve public HTTP and protocol contracts, configuration formats, persisted data and security behavior unless the change explicitly targets them.

## Scope: where the layering applies

| Area | Expected shape | Why |
| --- | --- | --- |
| Protocol and trust core: OID4VCI, OID4VP, authorization, credential formats, trust evaluation, sessions | Use cases in `application/`, rules in `domain/`, infrastructure behind `ports/` | Security-critical branching that must be testable without HTTP or a database; real extension points (formats, claims providers, trust sources, KMS, storage). |
| Administrative CRUD: tenant, client, credential/issuance/presentation configuration, status-list configuration, audit log, config import/export | A feature service with an injected TypeORM repository | Read, validate and save have little logic; extra layers add ceremony. |

CRUD services keep DTO validation in the controller, scope every query to the tenant, throw `NotFoundError` subclasses or Nest HTTP exceptions and contain no protocol logic. When a CRUD service gains business rules or becomes a dependency of the protocol core, extract a port for what the core needs. The migration is done when the protocol and trust core follows the target shape and the ratchet baseline has no core entries.

## Dependency direction

```text
Inbound adapter → Application / use case → Domain
                          ↓
                    Outbound port
                          ↑
                 Infrastructure adapter
```

Arrows are source dependencies, not call order. The application owns its outbound ports; adapters depend inward on them. Nest modules are composition roots that bind ports to adapters. The code stays capability-oriented (`issuer/`, `verifier/`, `trust/`, …); there are no global `domain/` or `application/` folders.

| Role | Responsibility and placement |
| --- | --- |
| Controller / inbound adapter | Parse transport input, call a use case, map results and errors. |
| Use case / application service | Coordinate one workflow through domain rules and ports. |
| Domain model / service | Infrastructure-independent rules and state. |
| Port | Application-owned contract for a required capability, next to its consumers. |
| Adapter | Implements a port with persistence, HTTP or an SDK. |
| Repository | Port with aggregate operations, explicit tenant scope and atomicity. |
| Entity | TypeORM representation; confined to persistence and composition. |
| DTO | API shape with validation and Swagger metadata; mapped at the boundary. |

## Feature folder shape

This is the single reference for where backend code goes. A feature only creates the folders it needs.

```text
feature/
├── feature.module.ts          # composition root: binds ports to adapters, typed settings
├── feature.controller.ts      # inbound adapter: DTO parsing, HTTP/protocol error mapping
├── feature-settings.ts        # typed capability settings + injection token
├── dto/                       # API shapes (validation, Swagger)
├── entities/                  # TypeORM entities (adapter role)
├── application/               # use cases, application errors (checked)
├── domain/                    # models, rules, domain errors (checked)
├── ports/                     # outbound contracts + injection tokens (checked)
├── adapters/                  # TypeORM repositories, HTTP/SDK clients, schedulers (*.job.ts)
└── feature.service.ts         # legacy/mixed service still being migrated
```

- **Errors.** Application and domain code throw plain `Error` subclasses. `AllExceptionsFilter` maps three base classes from `shared/domain/`: `NotFoundError` (a missing resource) to 404, `ConflictError` (a resource that already exists or is in use) to 409, and `NotSupportedError` (a feature this instance's configuration does not offer) to 501, keeping the message. Other application errors are mapped by the controller or protocol service that calls the use case.
- **Creates insert.** An API create stores a new resource with `insertNew` (`database/insert-new.ts`) or a repository port's `create`, never with `save`, which replaces a stored row with the same primary key. The primary key decides between concurrent creates and the taken ID becomes `ResourceIdTaken` (409). A service may check `existsForTenant` first for an early answer, but that check alone does not stop a concurrent create. Imports that replace stored resources use `save`.
- **Wiring.** A framework-free class with constructor dependencies is registered with a `useFactory` provider that lists its `inject` tokens. As a bare class provider without `@Injectable()`, Nest constructs it with `undefined` dependencies.
- **Request data.** Services receive plain values, never the Express `Request`. For audit metadata, controllers use the `@AuditMeta()` parameter decorator and pass an `AuditLogRequestMeta`.
- **Single use is a conditional update.** Codes, nonces, `request_uri`s and presentation responses are consumed with one conditional write (for example `SessionStore.updateIfUnconsumed` or `consumeRequestUri`) whose result decides who wins. Never read a flag and write it later.
- **Adapters are not a parking place.** `adapters/` is only checked for HTTP exceptions and imports of controllers, modules and other capabilities' adapters, so it must only hold port implementations.
- **Configuration.** Core code receives typed settings (for example `session/session-settings.ts` with its `SESSION_SETTINGS` token), not `ConfigService`.

## Reference implementations

Copy the patterns from these migrated areas when starting a new slice:

| Pattern | Where to look |
| --- | --- |
| Repository port, TypeORM adapter, shared SQLite/PostgreSQL contract test | `session/ports/session.repository.ts`, `session/adapters/typeorm-session.repository.ts`, `apps/backend/test/session/session-repository.contract.ts` |
| Application service for lookups and atomic single-use updates | `session/application/session-store.ts` |
| Use case with events and metrics behind ports | `session/application/change-session-state.ts` |
| Protocol use cases with a transport-neutral error mapped in the controller | `issuer/issuance/oid4vci/authorization/application/`, `domain/oauth-error.ts`, `authorize/authorize.controller.ts` |
| Characterization tests written before refactoring | `issuer/issuance/oid4vci/authorization/authorize/authorize.controller.spec.ts`, `verifier/oid4vp/presentation-verification.spec.ts` |
| Format registry and adapters | `issuer/configuration/credentials/` (issuance), `verifier/presentations/domain/credential-verifier-format.ts` and `verifier/presentations/adapters/` (verification) |
| External metadata behind a port with cache and HTTP adapter | `issuer/issuance/oid4vci/ports/authorization-server-metadata.ts`, `adapters/http-external-authorization-server-metadata-resolver.ts` |
| DI wiring test for factory-registered classes | `trust/trust-module-wiring.spec.ts`, `issuer/issuance/oid4vci/authorization/authorization-module-wiring.spec.ts` |
| Administrative CRUD without extra layers | `verifier/presentations/configuration/presentation-config.service.ts` |

## Capability map

```text
apps/backend/src/
├── app.module.ts      # composition root
├── core/              # health, service info and version, global interceptors
├── platform/          # configuration (Joi schemas), config import/portability, data encryption, observability
├── shared/            # feature-independent helpers; must not import features
├── auth/              # management authentication, clients, users, tenants, roles
├── crypto/            # key chains, KMS adapters (crypto/key/kms/adapters/)
├── database/          # TypeORM setup and migrations
├── issuer/
│   ├── configuration/ # credential and issuance configs, format registry, attribute providers, webhook endpoints
│   ├── issuance/
│   │   ├── offer/     # credential offer management API
│   │   └── oid4vci/   # OID4VCI: application/, domain/, ports/, adapters/, metadata, well-known
│   │       └── authorization/  # built-in, chained, OID4VP-based and interactive authorization
│   ├── status-list/   # Token Status List
│   └── trust-list/    # managed trust lists
├── verifier/
│   ├── presentations/ # presentation configs, verifier format registry and adapters, credential checks
│   ├── oid4vp/        # OID4VP request objects and responses
│   ├── verifier-offer/# presentation request API
│   ├── iso18013/      # ISO 18013-7 (mdoc over the DC API)
│   └── resolver/      # key resolution for verification
├── registrar/         # registrar adapters (EUDI Hub) and registrar-neutral certificate storage
├── session/           # session lifecycle, events, retention, session logs
├── storage/           # file storage (local, S3)
├── trust/             # trust store, LoTE lists, OpenID Federation, X.509 validation
├── webhook/           # outbound webhooks and the outbound URL policy
└── audit-log/         # administrative audit log
```

Placement rules: put protocol and business behavior in its feature directory; put application-wide technical capabilities in `platform/`; put code in `shared/` only when it is feature-independent and safe to import from anywhere. Every injectable provider has one owning module; other features import that module instead of registering the provider again. Avoid `forwardRef()` unless a real runtime cycle cannot be removed by changing ownership.

## How to add …

### A management endpoint

1. Add the handler to the feature controller. Controllers are served under the global `/api` prefix, so `@Controller("session")` becomes `/api/session`. Express takes the first route that matches, so declare a literal path such as `@Get("stats")` before `@Get(":id")` in the same controller; `apps/backend/test/route-conflicts.e2e-spec.ts` fails when a route can never be reached, and two routes with the same method and path stop the backend at startup (`ROUTE_CONFLICT_POLICY` in `main.helpers.ts`).
2. Protect it with `@Secured([Role.…])` (`auth/secure.decorator.ts`, roles in `auth/roles/role.enum.ts`) and take the tenant from `@Token()`. Never trust a tenant id from the request body. One listed role is enough; `@Secured([…], { match: "all" })` requires every role. A route that changes a resource both sides share, secured with `[Role.Issuances, Role.Presentations]`, also checks in its service that the caller manages every side that uses the resource (`assertManagesSides` in `auth/domain/configuration-side.ts`; the controller maps its error with `throwUsedByOtherSide`), and a feature whose configurations or stored records name a webhook endpoint registers a `WebhookEndpointUserSource`. A use that leaves no lasting row, such as a credential offer whose session retention removes while refresh tokens still name the endpoint, records its side on the endpoint instead (`WebhookEndpointSides.claim` or `claimUnrecorded`, reached through a port of the feature such as `IssuanceWebhookEndpoints`). `@Secured` also refuses a token without a tenant with `403`, so the handler can read `token.entity`; only a route that serves callers without a tenant, such as the root client, passes `{ tenant: "optional" }` and is added to the list in `apps/backend/test/auth/tenant-context.e2e-spec.ts`. A handler's `@Secured` replaces the controller's roles and tenant option instead of adding to them, so list every role the handler needs. Roles include narrower ones (`IMPLIED_ROLES` in `packages/eudiplo-config-format/src/role-model.ts`), and `JwtStrategy` expands them before any check, so list only the narrowest role that allows the action, for example `issuance:read` for a read of issuer data: `issuance:offer`, `issuance:manage` and `tenant:admin` pass too. A new role needs an entry in that table and in `allRoles`.
3. Validate input with a DTO and describe it with Swagger decorators (`@ApiTags`, `@ApiOperation`, `@ApiResponse`); the OpenAPI spec at `/api/docs-json` and the SDK are generated from them.
4. Put the logic in the owning service or use case, not in the controller. When the caller can act on an error, give it a stable code with the `errorCode` option where the controller or adapter maps the use case's error to an HTTP exception, for example `throw new ConflictException(message, { errorCode: "KEY_CHAIN_IN_USE" })` for a `KeyChainInUseError`; use cases and domain code keep throwing their own errors, without `@nestjs/common` exceptions; `AllExceptionsFilter` sends it as `errorCode` (and, until 12.0, as `code`), also when the exception's body is an object that has only an upper-case `code` (`A-Z`, digits, `_`). Do not give an exception both the option and a different `code` in its body: the body keeps its `code`.
5. Add unit tests and an E2E test (`apps/backend/test/<area>/*.e2e-spec.ts`), then regenerate the SDK with the backend running (`pnpm gen:sdk`) and commit the result.

### Request validation with a schema on the parameter

A request body is validated either through a `createZodDto` class (nestjs-zod) or through a zod schema on the parameter decorator, `@Body({ schema })`, which NestJS validates with its Standard Schema support. `createAppValidationPipe()` runs both, and both answer a failure with the same `400` body. The attribute provider, audit log and secret endpoints use the second form as a pilot for leaving nestjs-zod; other modules keep `createZodDto` until that is decided. To move a module without changing its OpenAPI document or SDK types:

1. Replace each body or response DTO class with `documentAs(schema, "<old class name>")` (`shared/common/zod/standard-schema-openapi.ts`) and a type of the same name, `z.infer<typeof schema>`; the component keeps its name and position. A query DTO had no component: replace it with the plain `z.object(...)` and a type of the same name, without `documentAs`, so `@nestjs/swagger` splits it into query parameters.
2. Pass it as `@Body({ schema: XDto })` or `@Query({ schema: XDto })` and drop `@ApiBody({ type: XDto })`. A response becomes `@ApiResponse({ status, standardSchema: XDto, isArray })` instead of `type: XDto` or `type: [XDto]`, and a class-based response DTO refers to it with `@ApiProperty({ description, ...schemaRef(XDto) })` instead of `type: () => XDto`; type that field with a type-only import (`import { type XDto as X }`), since SWC would otherwise reflect the schema of the same name as the property's type. Describe each query parameter with `.meta({ description })` on its field instead of `@ApiPropertyOptional`. A parameter without `schema` and without a DTO class is not validated.
3. Before the change, copy the module's components, request bodies, responses (under `responses`, keyed `<METHOD> <path> <status>`) and the parameters of each operation whose query or path you move to `{ schema }` (under `parameters`, keyed `<METHOD> <path>`) from the generated document into `apps/backend/test/openapi/standard-schema-migrated.json`; `openapi.e2e-spec.ts` checks the migrated module still produces them, and a later deliberate change to the schema updates that file too. Compare the whole `/api/docs-json` of a `nest build` (what `pnpm gen:sdk` reads) before and after as well, ignoring the order of keys inside a schema: nestjs-zod's order differs between the management and the protocol document, so the exported `schemas.gen.ts` of the SDK may reorder keys while its types stay the same. Unlike `createZodDto`, the Standard Schema pipe drops own `__proto__` keys before it validates, so a strict schema accepts a body that has one.

### A wallet-facing or public endpoint

Protocol endpoints (OID4VCI, OID4VP, ISO 18013-7, `.well-known`, public status and trust lists) must not carry the `/api` prefix. Add the route to `GLOBAL_PREFIX_EXCLUSIONS` in `main.helpers.ts` (covered by `main.helpers.spec.ts`). Map application errors to the protocol's error format in the controller (for example `OAuthError` for OAuth endpoints).

### Personal data kept beside a session

A module that stores personal data per issuance session in its own table, such as the tokens and claims of an authentic source, must remove it with the session's claims at the end of the retention period. Implement `SessionClaimsHolder` (`session/ports/session-claims-holder.ts`) in an adapter of that module and register it with `SessionClaimsHolders` (exported by `SessionModule`) in the module's `onModuleInit`; `CleanupSessions` then asks it which sessions it holds data for and removes the data of those whose claims are due (legal holds are respected). A foreign key with `ON DELETE CASCADE` to `session` alone is not enough: an issuance record that is kept loses its claims but is not deleted. Cover the registration with a test in `test/session/session-retention.e2e-spec.ts`.

### A database migration

1. Change the entity, then create the migration from `apps/backend` with `pnpm migration:create src/database/migrations/<Name>` (commands: [Development setup](./development-setup.md#database-migrations)).
2. Make it work on SQLite and PostgreSQL and idempotent: check with `queryRunner.getTable()` / `findColumnByName()` before changing a table, as the existing migrations do. Implement `down()` where possible.
3. Export the class from `src/database/migrations/index.ts`; migrations are loaded from that index, not by file glob.
4. Cover data changes with a spec (see `src/database/*-migration.spec.ts`) and run the specs in `test/migrations/`, each of which shares one PostgreSQL container across its suites (`test/migrations/postgres.ts`). A migration that only adds one column goes in `nullable-columns.e2e-spec.ts` through `describeNullableColumn`; any other goes in the spec for its area, or in a new `<area>.e2e-spec.ts` that calls `useSharedPostgres()`.

A pure source move of an entity needs no migration. Migrations run on startup, so a schema change in a release reaches every installation automatically.

### An environment variable

1. Add the key to the Joi schema of the owning capability (`<feature>-validation.schema.ts`) with a default, `.description(…)` and `.meta({ group, order })`. A new schema file is added to `platform/config/combined.schema.ts`. No configuration file can name the variable as a `${VAR}` placeholder unless the meta also sets `placeholder: "global"` (global `kms.json` only) or `placeholder: "any"` (`platform/config/config-variable-scope.ts`). `any` lets every tenant file name it besides the tenant's own `EUDIPLO_<TENANT>__…` variables, so keep it to values every tenant may read, and add it to `BUILT_IN_TENANT_VARIABLES` in `packages/eudiplo-config-format/src/tenant-placeholders.ts`, which the CLI validator uses. Then add it to the table in [variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use).
2. Read the value once into typed settings in the module; do not inject `ConfigService` into core code.
3. The [environment variable reference](../reference/environment-variables.md) is generated from this schema at docs build time (`<ConfigTable group="…" />`); a new group needs a section there.
4. If the variable is required, add a placeholder to `.env.example`; CI runs `pnpm check:env-example`.
5. Do not add an environment variable that turns off a check of the normal flow for the whole instance. The resource that needs the exception opts in with its own `allow<…>` field that defaults to `false`, such as `allowUntrustedIssuers` and `allowOverasking` of a presentation configuration, and the Web Client warns while it is on. A removed `SKIP_*` variable goes into `platform/config/removed-skip-flags.ts`, so the backend refuses to start while it is still set to `true` and names the field to set instead.

### An adapter or format

| Extension | Contract | Registration |
| --- | --- | --- |
| Credential format (issuance) | `CredentialIssuerFormat` (`issuer/configuration/credentials/domain/`) | `CredentialIssuerFormatRegistry` in `credential-issuance.module.ts` |
| Credential format (verification) | `CredentialVerifierFormat` (`verifier/presentations/domain/`) | `credential-verifier-format-registry.ts`; OID4VP and ISO 18013-7 resolve formats from it |
| File storage | `FileStorage` in `storage/storage.types.ts` | `FILE_STORAGE` factory in `StorageModule.forRoot()`, selected by `STORAGE_DRIVER`; add the value to `storage-validation.schema.ts` |
| KMS provider | `KmsAdapter` (`crypto/key/kms/kms-adapter.ts`) | `kms-provider.registry.ts` and the provider schema in `crypto/key/schemas/kms-config.schema.ts` |
| Claims source | `CredentialClaimsProvider` (`issuer/configuration/credentials/domain/credential-claims.ts`) | `ConfiguredCredentialClaimsProvider` in `application/`, with the webhook adapters |
| Revocation check of an issuer certificate path | `CertificatePathRevocation` (`trust/ports/certificate-path-revocation.ts`); an undeterminable status resolves with `isValid: false` and an `error` | `CERTIFICATE_PATH_REVOCATION` in `trust.module.ts`, bound to `CrlCertificatePathRevocation` (`trust/adapters/`), which wraps `CrlValidationService` |

OpenID Federation is split the same way: the `FederationResolver` port (`trust/ports/`) with the `LocalFederationResolver` ([`@owf/openid-federation`](https://github.com/openwallet-foundation-labs/identity-common-ts/tree/main/packages/openid-federation)) and `HttpFederationResolver` (external trust engine) adapters in `trust/adapters/`, selected by `FEDERATION_RESOLVER` in `trust.module.ts`, and `FederationTrustService` for trust modes, caching and metrics. Another resolver is added as an adapter of the port and a `FEDERATION_RESOLVER` value. The tenant's own entity configuration comes from the `FederationEntityProvider` port (`trust/ports/`) with the `LocalFederationEntityProvider` (signs with the `federation` key chain through `@owf/openid-federation`) and `HttpFederationEntityProvider` (passes on a trust engine's signed entity configuration) adapters, selected by `FEDERATION_ENTITY_PROVIDER`. The metadata it contains is assembled by `PublishEntityConfiguration` in `issuer/issuance/federation-entity/` from the issuer metadata (`BuildIssuerMetadata`) and the verifier metadata (`VerifierMetadataService`).

### A registrar adapter

A registrar issues access certificates for access key chains and registration certificates for presentation configurations and the issuer. `registrar/` separates what differs per registrar from what EUDIPLO checks and stores for every registrar:

- **Registrar-neutral storage** (`RegistrarStorageModule`). `AccessCertificateStorage` prepares a request (`prepare`: refuses anything but a standalone access key chain and creates its CSR), recognizes a certificate a registrar issued for the key although its answer was lost (`issuedFor`), and stores an issued certificate as the key chain's active certificate, with the issuing CA that `IssuingCaService` fetches from the certificate's Authority Information Access URL. `RegistrationCertificateStorage` reads what a certificate is requested for (`verifierRequest`: the DCQL query with `<TENANT_URL>` resolved, and the purpose and privacy policy of the request or of `registration_cert`; `issuerRequest`: the credential types) and stores the JWT (`storeVerifier`, `storeIssuer`) with the checks every registration certificate gets: the overasking check for a verifier, every credential type listed for an issuer. Adapters hand certificates over as `IssuedCertificate<T>`; when storing fails, its optional `revoke()` is called best-effort, so no unused certificate stays valid at the registrar.
- **One adapter per registrar**, in its own folder and module; `eudi-hub/` is the example. It contains the registrar's HTTP client (through the outbound URL policy), its request DTOs and a controller under `/api/<registrar>`, secured with `registrar:manage` and additionally `presentation:manage` or `issuance:manage` with `match: "all"` for registration certificates. The adapter maps the DCQL query or the credential types to the registrar's API, maps its errors to HTTP responses and imports `RegistrarStorageModule`. `RegistrarModule` imports every adapter module.

There is no common `/api/registrar` endpoint: registrars differ in how EUDIPLO authenticates (a pasted portal token at the EUDI Hub), in their organization model and in the fields a certificate needs, so a shared request body would either lose fields or carry registrar-specific options. The shared seam is the storage and its checks; a common API can follow once two adapters show what their requests have in common.

## Current boundary enforcement

`apps/backend/src/platform/module-boundaries.spec.ts` and `apps/backend/test/architecture/dependency-rules.spec.ts` run with `pnpm --filter @eudiplo/backend test`. They use the TypeScript compiler API, so no extra lint tool is involved.

- Files in feature-local `application/`, `domain/` and `ports/` folders are migrated core code and are checked automatically (tests excluded). `adapters/`, `infrastructure/` and `entities/` are infrastructure; `*.controller.ts` and `*.module.ts` are inbound adapters and composition roots.
- Core checks follow the transitive local import graph, including type-only imports, re-exports, dynamic imports and path aliases. Computed imports in core code are rejected.
- Application code may import only `Inject`, `Injectable` and `Optional` from `@nestjs/common`; domain and port code may not depend on NestJS. The forbidden packages are `forbiddenPackages` in `test/architecture/dependency-rules.ts`. Add newly encountered infrastructure SDKs there with a fixture test.
- Domain code must not depend on application code; ports may use domain models but not application classes.
- Controllers may not depend on TypeORM or on repositories (`*.repository.ts`), also through barrel exports.
- `shared/` must not import features, and removed catch-all directories cannot come back.

### Ratchet baseline

`apps/backend/test/architecture/architecture-baseline.json` lists existing debt per file and category, so it can only shrink. The test fails when a file gains a category that is not in the baseline, and when the baseline lists a category the file no longer has. After removing debt, regenerate and commit it with the change:

```bash
UPDATE_ARCHITECTURE_BASELINE=1 pnpm --filter @eudiplo/backend test
```

Do not regenerate to accept new debt; move the dependency behind a port or into the controller or module instead. Legacy files are only checked for the ratchet categories, and the checks cannot prove runtime wiring, so keep adapter contract tests, DI wiring tests and HTTP E2E tests next to them.

## Before you open a pull request

```bash
pnpm --filter @eudiplo/backend run format:check
pnpm --filter @eudiplo/backend run lint
pnpm --filter @eudiplo/backend run build
pnpm --filter @eudiplo/backend run test
```

Run the affected E2E suites when module wiring, persistence or a protocol flow changes ([Testing](./testing.md#e2e-testing)), and update the documentation page that owns the behavior.
