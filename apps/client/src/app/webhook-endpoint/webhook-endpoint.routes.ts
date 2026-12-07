import type { Routes } from '@angular/router';
import { unsavedChangesGuard } from '../guards/unsaved-changes.guard';
import { requireRole, SHARED_WRITE_ROLES } from '../services/resource-roles';
import { WEBHOOK_EVENT_READ_ROLES } from './webhook-delivery';

export const webhookEndpointRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./webhook-endpoint-list/webhook-endpoint-list.component').then(
        (m) => m.WebhookEndpointListComponent
      ),
  },
  {
    path: 'create',
    ...requireRole(SHARED_WRITE_ROLES),
    loadComponent: () =>
      import('./webhook-endpoint-create/webhook-endpoint-create.component').then(
        (m) => m.WebhookEndpointCreateComponent
      ),
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: ':id',
    loadComponent: () =>
      import('./webhook-endpoint-show/webhook-endpoint-show.component').then(
        (m) => m.WebhookEndpointShowComponent
      ),
  },
  {
    path: ':id/events',
    ...requireRole(WEBHOOK_EVENT_READ_ROLES),
    loadComponent: () =>
      import('./webhook-endpoint-events/webhook-endpoint-events.component').then(
        (m) => m.WebhookEndpointEventsComponent
      ),
  },
  {
    path: ':id/edit',
    ...requireRole(SHARED_WRITE_ROLES),
    loadComponent: () =>
      import('./webhook-endpoint-create/webhook-endpoint-create.component').then(
        (m) => m.WebhookEndpointCreateComponent
      ),
    canDeactivate: [unsavedChangesGuard],
  },
];
