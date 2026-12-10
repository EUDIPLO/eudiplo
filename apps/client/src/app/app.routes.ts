import type { Routes } from '@angular/router';
import { unsavedChangesGuard } from './guards/unsaved-changes.guard';
import { AuthGuard } from './guards/auth.guard';
import { getRole, TENANT_ADMIN_ROLES } from './services/jwt.service';
import { RoleGuard } from './guards/roles.guard';
import { DOCS_PAGES } from './docs/docs-pages';

// Feature route imports
import {
  issuanceConfigRoutes,
  issuanceOfferRoutes,
  credentialConfigRoutes,
  attributeProviderRoutes,
} from './issuance/issuance.routes';
import { issuancePolicyRoutes } from './issuance/issuance-policy/issuance-policy.routes';
import { webhookEndpointRoutes } from './webhook-endpoint/webhook-endpoint.routes';
import {
  ISSUANCE_READ_ROLES,
  PRESENTATION_READ_ROLES,
  SHARED_READ_ROLES,
} from './services/resource-roles';
import { oidcClientRoutes } from './oidc-client/oidc-client.routes';
import { keyManagementRoutes } from './key-management/key-management.routes';
import { KEY_CHAIN_ROLES } from './key-management/key-chain.service';
import {
  presentationConfigRoutes,
  presentationOfferRoutes,
} from './presentation/presentation.routes';
import { sessionManagementRoutes } from './session-management/session-management.routes';
import { statusListRoutes } from './status-list-management/status-list.routes';
import { clientRoutes, tenantRoutes } from './tenants/tenants.routes';
import { trustListRoutes } from './trust-list/trust-list.routes';
import { federationTrustAnchorRoutes } from './federation-trust-anchor/federation-trust-anchor.routes';
import { userRoutes } from './users/users.routes';
import { deferredIssuanceRoutes } from './deferred-issuance/deferred-issuance.routes';
import { secretRoutes } from './secrets/secrets.routes';
import { SECRET_ROLES } from './secrets/secret.service';

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'dashboard',
    data: { docs: DOCS_PAGES.overview },
    loadComponent: () =>
      import('./dashboard/dashboard.component').then((m) => m.DashboardComponent),
    canActivate: [AuthGuard],
  },
  {
    path: 'settings/connection',
    data: { docs: DOCS_PAGES.connection },
    loadComponent: () =>
      import('./settings/connection-settings/connection-settings.component').then(
        (m) => m.ConnectionSettingsComponent
      ),
    canActivate: [AuthGuard],
  },
  {
    path: 'settings/config-portability',
    loadComponent: () =>
      import('./config-portability/config-portability.component').then(
        (m) => m.ConfigPortabilityComponent
      ),
    canDeactivate: [unsavedChangesGuard],
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.configurationAsCode, role: TENANT_ADMIN_ROLES },
  },
  { path: '', redirectTo: '/dashboard', pathMatch: 'full' },
  // Pages of the removed sandbox registrar integration; old bookmarks land on the dashboard.
  { path: 'registrar', redirectTo: '/dashboard', pathMatch: 'full' },
  { path: 'schema', redirectTo: '/dashboard', pathMatch: 'prefix' },
  { path: 'schema-metadata', redirectTo: '/dashboard', pathMatch: 'prefix' },

  // Tenant & Client routes
  {
    path: 'clients',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.apiClients, role: getRole('clients:manage') },
    children: clientRoutes,
  },
  {
    path: 'users',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.users, role: getRole('users:manage') },
    children: userRoutes,
  },
  {
    path: 'tenants',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.tenants, role: getRole('tenants:manage') },
    children: tenantRoutes,
  },

  {
    // Every secrets endpoint needs secrets:manage, so the forms need no role of their own.
    path: 'secrets',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.secrets, role: SECRET_ROLES },
    children: secretRoutes,
  },

  // Admin routes
  {
    path: 'admin/activity-logs',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.activityLogs, role: getRole('audit:read') },
    loadComponent: () =>
      import('./admin/admin-activity-logs/admin-activity-logs.component').then(
        (m) => m.AdminActivityLogsComponent
      ),
  },

  // Offer routes (issuance & presentation)
  {
    path: 'offer',
    canActivate: [AuthGuard],
    children: [
      {
        path: 'issuance',
        canActivate: [RoleGuard],
        data: { docs: DOCS_PAGES.issuanceOffers, role: getRole('issuance:offer') },
        children: issuanceOfferRoutes,
      },
      {
        path: 'presentation',
        canActivate: [RoleGuard],
        data: { docs: DOCS_PAGES.presentationRequests, role: getRole('presentation:request') },
        children: presentationOfferRoutes,
      },
    ],
  },

  // Issuance routes
  {
    // Pending deferred issuance: approvers decide, integrations that complete it read
    path: 'deferred-issuance',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.deferredIssuance, role: ['issuance:approve', 'issuance:offer'] },
    children: deferredIssuanceRoutes,
  },
  {
    path: 'issuance-config',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.issuanceConfiguration, role: ISSUANCE_READ_ROLES },
    children: issuanceConfigRoutes,
  },
  {
    path: 'credential-config',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.credentialConfiguration, role: ISSUANCE_READ_ROLES },
    children: credentialConfigRoutes,
  },
  {
    path: 'issuance-policies',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.issuancePolicies, role: ISSUANCE_READ_ROLES },
    children: issuancePolicyRoutes,
  },
  {
    path: 'attribute-providers',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.attributeProviders, role: ISSUANCE_READ_ROLES },
    children: attributeProviderRoutes,
  },
  {
    path: 'webhook-endpoints',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.webhooks, role: SHARED_READ_ROLES },
    children: webhookEndpointRoutes,
  },

  // Key & Certificate routes
  {
    path: 'keys',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.keys, role: KEY_CHAIN_ROLES },
    children: keyManagementRoutes,
  },
  {
    path: 'kms',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.kms, role: KEY_CHAIN_ROLES },
    loadComponent: () =>
      import('./key-management/key-management-providers/key-management-providers.component').then(
        (m) => m.KeyManagementProvidersComponent
      ),
  },

  // Status list routes
  {
    path: 'status-lists',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.statusLists, role: ISSUANCE_READ_ROLES },
    children: statusListRoutes,
  },
  {
    path: 'status-list-config',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.statusLists, role: ISSUANCE_READ_ROLES },
    loadComponent: () =>
      import('./status-list-config/status-list-config.component').then(
        (m) => m.StatusListConfigComponent
      ),
    canDeactivate: [unsavedChangesGuard],
  },

  // Session management routes
  {
    path: 'session-management',
    data: { docs: DOCS_PAGES.sessions },
    canActivate: [AuthGuard],
    children: sessionManagementRoutes,
  },

  // Presentation config routes
  {
    path: 'presentation-config',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.verificationConfigs, role: PRESENTATION_READ_ROLES },
    children: presentationConfigRoutes,
  },

  // OpenID Connect clients that sign users in with a wallet
  {
    path: 'oidc-clients',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.oidcClients, role: PRESENTATION_READ_ROLES },
    children: oidcClientRoutes,
  },

  // Trust list routes: issuers publish trust lists, verifiers accept issuers from them
  {
    path: 'trust-list',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.trustLists, role: SHARED_READ_ROLES },
    children: trustListRoutes,
  },

  // Federation trust anchors: issuance and presentation configurations trust them by entity ID
  {
    path: 'federation-trust-anchor',
    canActivate: [AuthGuard, RoleGuard],
    data: { docs: DOCS_PAGES.federation, role: SHARED_READ_ROLES },
    children: federationTrustAnchorRoutes,
  },

  // Last: an address no route above matches, such as a mistyped one or a page of an older version.
  {
    path: '**',
    loadComponent: () => import('./common/not-found.component').then((m) => m.NotFoundComponent),
    canActivate: [AuthGuard],
  },
];
