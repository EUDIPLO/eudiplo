import type { Routes } from '@angular/router';
import { unsavedChangesGuard } from '../../guards/unsaved-changes.guard';
import { ISSUANCE_WRITE_ROLES, requireRole } from '../../services/resource-roles';

export const issuancePolicyRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./issuance-policy-list/issuance-policy-list.component').then(
        (m) => m.IssuancePolicyListComponent
      ),
  },
  {
    path: 'create',
    ...requireRole(ISSUANCE_WRITE_ROLES),
    loadComponent: () =>
      import('./issuance-policy-edit/issuance-policy-edit.component').then(
        (m) => m.IssuancePolicyEditComponent
      ),
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: ':id',
    loadComponent: () =>
      import('./issuance-policy-show/issuance-policy-show.component').then(
        (m) => m.IssuancePolicyShowComponent
      ),
  },
  {
    path: ':id/edit',
    ...requireRole(ISSUANCE_WRITE_ROLES),
    loadComponent: () =>
      import('./issuance-policy-edit/issuance-policy-edit.component').then(
        (m) => m.IssuancePolicyEditComponent
      ),
    canDeactivate: [unsavedChangesGuard],
  },
];
