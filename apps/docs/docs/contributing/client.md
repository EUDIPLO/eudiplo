---
title: Client Development
---

# Client development

The web client (`apps/client`, package `@eudiplo/client`) is an Angular application with standalone components and Angular Material. It talks to the backend through the generated `@eudiplo/sdk-core` client; a few calls still use Angular `HttpClient`, whose `core/auth.interceptor.ts` adds the token: the issuer metadata import and the tenant's own issuer metadata for Import from Credential Config and the query builder hints (`presentation/presentation-config/issuer-metadata-browser/issuer-metadata.service.ts`, used through `presentation/presentation-config/issuer-metadata-browser/tenant-credential-catalog.service.ts`), the authorization server metadata lookup in `core/api.service.ts` and the response submission in `session-management/session-management-show/session-management-show.component.ts`. `IssuanceConfigService.getStoredConfig()` reads the tenant's own issuer metadata through the SDK client with a hand-written path, since the SDK has no function for that route.

## Commands

Run from the repository root:

```bash
pnpm --filter @eudiplo/sdk-core build        # once, and after regenerating the SDK
pnpm dev:client                              # ng serve on http://localhost:4200
pnpm --filter @eudiplo/client build
pnpm --filter @eudiplo/client test           # unit tests (Vitest), watch mode
pnpm --filter @eudiplo/client lint           # ESLint (ng lint)
pnpm --filter @eudiplo/client format         # Prettier; format:check only checks
```

`dev`, `build`, `watch` and `test` first run `pnpm gen:api`, which regenerates `src/app/utils/schemas.json` (git-ignored). The JSON editors validate configuration against these schemas.

Sign in at `http://localhost:4200` with the backend URL and a client id and secret, for example `AUTH_CLIENT_ID` / `AUTH_CLIENT_SECRET` from `apps/backend/.env`.

## Calling the backend

Use the generated functions of `@eudiplo/sdk-core` (for example `tenantControllerGetTenant`); do not call `HttpClient` with hand-written URLs. `core/api.service.ts` configures the SDK client with the instance URL and the access token.

Show the backend's reason when a request fails. The SDK throws the parsed response body, not an `Error`, so build the message with `getApiErrorMessage(error, 'Failed to …')` from `utils/error-message.ts` (`getHttpErrorMessage` for an `HttpClient` call) and open it with `openErrorSnackBar` from `utils/error-snackbar.ts`, which keeps a long message on screen long enough to read. In a form, `showIssuesAtFields` from `utils/form-errors.ts` puts the issues of a `400 Validation failed` response under their fields. A change to a webhook endpoint, trust list or federation trust anchor that a side the caller does not manage uses answers `403` with `errorCode` `REFERENCED_BY_OTHER_SIDE` and a sentence that names the missing role ([resources both sides use](../operate/tenants-and-access.md#resources-both-sides-use)), which `getApiErrorMessage` shows like any other; `referencedByOtherSide` from `common/other-side.ts` returns that sentence for a page that keeps it on screen. A page that already sees such a reference says so before the request with `otherSideReason` and `<app-restriction-notice>` from `common/restriction-notice.component.ts`. A page that loads several sources reports the failed ones in one snackbar with `reportSourceFailures` from `common/load-source.ts`, which names the requests the backend did not answer once. When a page cannot load its data, show `<app-load-error>` from `common/load-error.component.ts` with its Retry instead of an empty list or a form with default values; a list based on `BaseAsyncListComponent` names its `loadFailedMessage` and shows the `loadError` it sets. Give that list's page heading `#listHeading` and `tabindex="-1"`: a retry removes the error card with its focused Retry button, so after a successful retry focus moves to the heading, unless the user has moved it elsewhere meanwhile. Other screens do the same with `focusAfterRenderIfLost` from `common/focus-if-lost.util.ts`, for example to a card title with `tabindex="-1"`, and also after an action that can end with focus nowhere, for example a Save clicked in Safari, which does not focus a clicked button.

`GET /api/issuer/config` writes for a caller with `issuance:manage` when the tenant has no issuance configuration ([store it](../issuance/issuance-configuration.md#2-store-it)). Read it with `IssuanceConfigService.getConfig()` (`issuance/issuance-config/issuance-config.service.ts`) only on a page where the user sets up or uses issuance, such as **Issuer Settings** and the offer form. Do not read it elsewhere just to look something up: call `getStoredConfig()` of the same service, as the dashboard does for its setup guide and the issuer registration certificate. It first asks the tenant's public issuer metadata whether a configuration exists and reads the configuration only then, whatever the caller's roles. For a tenant without configuration it returns `undefined`: show that as the state it is and link to **Issuer Settings**, as the setup guide does. When the backend does not answer that request (no answer, or a proxy's answer instead), it rejects without reading, and the page reports the issuer settings as not loaded. A page that looks for what the configuration references, such as the pages and forms of trust lists and federation trust anchors, calls `lookUpStoredConfig()` instead, which also sends nothing without `issuance:read`. For a tenant without configuration it answers `none-stored`: treat that like a configuration that references nothing. After a proxy's answer it reads for a caller without `issuance:manage`, whose read stores nothing, and tells a caller with that role `not-read`: say so with `<app-issuance-config-not-read>` (`issuance/issuance-config/issuance-config-not-read.component.ts`), which gives the reason, links to **Issuer Settings**, says that opening it creates the default too, and says to choose **Edit**; its content names what to look for and on which tab. Then let the backend's refusal of the change name the reference, and keep it on screen until the next attempt (`refusalSentence` from `utils/error-message.ts`), since the page cannot look it up. In a spec, `answerIssuerMetadata` from `issuance/issuance-config/issuance-config.testing.ts` sets what the issuer metadata says.

In a `@for` over the controls of a `FormArray`, track each row by its control (`track field`), not by `$index`. `formControlName` binds to its control only once, so a row that Angular reuses for another index after a removal, a reorder or a reload keeps editing a control that is no longer in the form. Do not bind an index into the `id` of a `matInput` either: it overwrites the id the `<mat-label>` points to once the row moves. When a removed row held focus, call `focusRowAfterRemoval` from `common/focus-if-lost.util.ts`: it moves focus to the row now in its place, to the new last row when the removed one was last, or to the section's Add button when none is left.

When an action cannot be used right now, keep its button focusable and say why: `disabled` with `disabledInteractive` and the reason in `matTooltip`, as on Reset to Defaults in the settings screens. Material does not block clicks on such a `<button>` (only on links), so the click handler checks the same condition again. `appConfigManaged` locks a Material button through its `ariaDisabled` input and so keeps the button's own `aria-disabled`. For a missing role, use `appRequiresRole` (`src/app/common/role-lock.directive.ts`) with the role the action needs, for example `issuance:manage` on Edit: it keeps the button focusable, names the role in the tooltip and blocks the click before the handler or `routerLink` runs. Roles come from `GET /api/auth/me` with the roles they include, so check the narrowest role that allows the action, and refuse form routes without it through route `data.role`.

A form's Save is not such an action while fields are missing or invalid: keep it enabled and let the submit handler mark every field touched, say in the snackbar which sections hold errors, open a collapsed section or panel that holds the first one and move focus to that field. `showFieldsToFix` from `common/field-to-fix.util.ts` does all but the opening. A form that opens an expansion panel passes it as `panel`, so that focus waits for the panel's opening transition, and `fallback` takes the focus when no field is invalid, such as an Add button for a list that must not be empty. A form in which a backend rejection does not keep it from saving passes the first field that does as `field` and names only the sections that hold such fields. A form with fields that formly or `[formControl]` binds, or with a select that shows the error of a list it fills, passes `() => firstFieldWithError(container())` as `field`, as the issuance offer form does. The trust list form passes both to `focusFieldToFix` and builds its snackbar with `sectionsWithErrors` and `fieldsToFixMessage`, because it also says when no entity is listed. Disable Save only while the save runs, with `disabledInteractive` and the reason in `matTooltip`. Other buttons that submit a form follow the same rule, such as Login, Next in the offer wizard and Generate Offer. What no field of the form can fix, such as a presentation configuration that is not ready, keeps such a button unavailable with the reason in its tooltip. Enter in a field submits a form without showing that tooltip, so the handler of a submit button says the reason in a snackbar, unless it is a check or request that is still running.

A create or edit page asks before its unsaved changes are lost. Its component implements `PageWithUnsavedChanges` from `services/unsaved-changes.service.ts`, usually with `hasUnsavedChanges()` returning `form.dirty`, and its route gets `canDeactivate: [unsavedChangesGuard]` from `guards/unsaved-changes.guard.ts`. The guard asks before Cancel, a link or the browser's Back button leaves the page, and `UnsavedChangesService` has the browser ask before a reload or a closed tab; Log out and the **Log in** of the session notices ask too. Mark the form pristine once a save succeeds, so the navigation after it does not ask. Whatever changes the form from code marks the control dirty, since Angular does not: a row button or a drag that removes or moves a row of a `FormArray`, a preset select that is not bound to the form, a value read from a selected file. A page that shows something only once, such as the generated secrets on Config Portability, returns true while it shows it and words its own `leaveQuestion()`.

Give an icon-only button (`mat-icon-button`, `matIconButton`) an `aria-label`, usually its tooltip text; otherwise screen readers read the icon name ("delete"). A button repeated per row names its row, for example `[attr.aria-label]="'View tenant ' + tenant.id"`. Lint enforces the label, and it rejects `console.log`: debug output can carry tokens or wallet responses, so log only with `console.warn` or `console.error`, and never whole responses.

When you add or change a backend endpoint, regenerate the SDK with the backend running and rebuild it:

```bash
pnpm gen:sdk   # reads http://localhost:3000/api/docs-json and builds the SDK
```

Commit the regenerated `packages/eudiplo-sdk-core/src/api` together with the backend change. CI fails when it is stale; check it locally with `pnpm sdk:check`.

## Folder map

```text
apps/client/src/
├── app/
│   ├── app.config.ts, app.routes.ts   # providers and top-level routes
│   ├── core/                # API service (SDK setup), reaction to refused requests, OIDC service, auth interceptor
│   ├── services/            # environment, theme, version check, frontend config, session notices, role change notice, unsaved changes, Grafana links, caller roles and tenant (jwt.service.ts)
│   ├── guards/              # auth.guard.ts, roles.guard.ts; both wait for the caller from GET /api/auth/me; unsaved-changes.guard.ts
│   ├── common/              # shared base list component, load error card, source loading, small utilities
│   ├── utils/               # reusable UI: editor, image field, schema validation; error messages
│   ├── login/, dashboard/, settings/
│   ├── issuance/            # credential configs, issuance config, offers, attribute providers
│   ├── presentation/        # presentation configs and requests
│   ├── session-management/, session-config/
│   ├── key-management/, trust-list/, status-list-config/, status-list-management/
│   ├── registrar/ (EUDI Hub dialogs), webhook-endpoint/, secrets/, config-portability/
│   ├── tenants/, users/, admin/   # tenants and clients, users, activity log
│   └── types/
├── styles/                  # shared Sass, on the include path (`@use 'page'`): _page.scss (page mixins), _a11y.scss (global .visually-hidden), _role-picker.scss (role picker of the tenant, client and user forms), _theme-colors.scss (palettes), _theme.scss (typeface, density, shapes)
├── environments/
└── test-setup.ts            # shared unit-test setup
```

`_theme-colors.scss` holds the Material 3 palettes of the theme, generated from the [brand colors](../brand.md) with `ng generate @angular/material:theme-color --primary-color='#343DFF' --tertiary-color='#964900'`. After regenerating, set primary tone 80 back to `#bec2ff` (the generator gives `#bfc2ff`). The generator also overwrites the `neutral` and `neutral-variant` palettes, which are set by hand to near-grey values so that surfaces and outlines carry no lavender tint; keep them as they are in the file. The parts of the theme that are not colors (typeface, density, corner radii, heading sizes and button shapes) are in `_theme.scss`.

Features follow a list / show / create pattern (`*-list/`, `*-show/`, `*-create/`) with routes in a `*.routes.ts` file and a feature service that wraps the SDK calls. Forms use Reactive Forms.

Every page links to the documentation page that explains it. The route names that page with `data: { docs: DOCS_PAGES.… }` (`src/app/docs/docs-pages.ts`), usually on the feature's top-level route in `app.routes.ts`, and child routes inherit it or name another one. The page header shows it with `<app-docs-link />` as its last action (on a detail page `<app-docs-link compact />`, before Delete or the More actions menu, so those stay last), and **Help for this page** in the toolbar's help menu opens the same page. `docs-routes.spec.ts` fails for a route whose page names no documentation page (it checks the route data, not the template, so add the button yourself), and `pnpm --filter @eudiplo/client check:docs-links` fails in CI when a linked docs page or heading no longer exists, so rename a docs page or heading together with its entry in `DOCS_PAGES`. A route that spreads `...requireRole(…)` gets its `data` from that helper: a later `data: { docs }` on the same route replaces the role, so name the page on the parent route instead.

## Tests

**Unit tests** use Vitest through the `@angular/build:unit-test` builder (`angular.json`: runner `vitest`, `isolate: true`, setup file `src/test-setup.ts`). Spec files sit next to the component as `*.spec.ts`. CI runs them in the Build Client job:

```bash
pnpm --filter @eudiplo/client test --watch=false
```

For a list on `BaseAsyncListComponent`, call `describeListStates()` from `common/base-async-list.testing.ts` in its spec. It tests the loading, empty and error states and the focus after Retry, and expects an `h2` page heading (or the `heading` it is given, such as `h1`), a Create icon button whose `aria-label` matches its tooltip (unless `createButton` is left out for a Create link in the page header with the empty state link's text), a loading indicator with an `aria-label`, an empty state with a link to `create` and the item ID as the first column (or, with `firstCell`, a text the first column contains, such as the item's name).

`src/test-setup.ts` provides in-memory `localStorage`/`sessionStorage`, a `matchMedia` stub and a never-settling `fetch` for the SDK client. To assert API calls, stub `fetch` and inspect the requests; the Angular builder cannot intercept `vi.mock('@eudiplo/sdk-core')`.

**Browser tests** use Playwright and live in `apps/client/e2e/`. They run in two modes:

- **Build mode** (`E2E_USE_BUILD=true`, used by the **E2E Tests (Client)** CI job) tests what ships. Build the backend and the client first; Playwright then runs `apps/backend/dist` against a fresh SQLite database in `apps/client/tmp/e2e-backend` (`e2e/support/start-backend.mjs`) and serves the production build with a generated `env.js`, like the client Docker image (`e2e/support/serve-dist.mjs`). The backend imports the demo tenant from `assets/config/demo` plus an external authorization server for the authorization code tests, and the tests sign in with the demo tenant's `test-client`. Imported resources are file-managed and read-only in the client, so tests that change data create their own resources.
- **Dev mode** (default) starts the backend (`pnpm run dev` in `apps/backend`) and `ng serve`, or reuses running servers. Sign-in uses a tenant client from `E2E_TENANT_CLIENT_ID` / `E2E_TENANT_CLIENT_SECRET`, read from the environment or `apps/backend/.env`; `E2E_ALLOW_ROOT_FALLBACK=true` falls back to `AUTH_CLIENT_ID` / `AUTH_CLIENT_SECRET`. The tests expect data like the demo tenant's.

```bash
pnpm --filter @eudiplo/config-format build && pnpm --filter @eudiplo/sdk-core build
pnpm --filter @eudiplo/backend build && pnpm --filter @eudiplo/client build
E2E_USE_BUILD=true pnpm --filter @eudiplo/client e2e
```

`e2e/cookbook.spec.ts` walks the [Issue and verify](../cookbooks/index.md) cookbook through the client, from tenant creation to the verified presentation. With `E2E_USE_BUILD=true` it continues with the Issue after a PID presentation cookbook, whose attribute provider needs the outbound URL settings of the build-mode backend. It signs in as root (`AUTH_CLIENT_ID` / `AUTH_CLIENT_SECRET`, `root`/`root` in build mode), creates a new tenant per run, and uses the headless wallet in `e2e/support/wallet.ts` in place of the phone.

Tests that use the claims webhook in `e2e/support/claims-provider.ts` also need the build-mode backend and are skipped without `E2E_USE_BUILD=true`.

`PLAYWRIGHT_API_URL` and `PLAYWRIGHT_TEST_BASE_URL` move the backend and client off ports 3000 and 4200. CI uploads the HTML report as the `client-e2e-report` artifact.

Specs import `test` and `expect` from `e2e/support/test.ts` instead of `@playwright/test`. Its fixture removes the page's routes after every test, so a `page.route` callback that is still running then does not fail the run. With `E2E_COVERAGE=true`, it also records Chromium's JavaScript coverage of every page, and after the run `monocart-coverage-reports` maps it back to `src/**/*.ts` through the build's source maps (`e2e/support/coverage.ts`). Files no test loaded count as uncovered; templates are not included. The HTML, LCOV and Cobertura reports land in `apps/client/coverage/e2e/`.

## Version check

After sign-in the client compares its build (`env.js`) with the backend's `GET /api/version`. Different revisions, or releases that differ in more than the patch version, show a warning banner. Local builds without version information are not checked.
