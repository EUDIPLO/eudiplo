import type { Routes } from '@angular/router';
import { unsavedChangesGuard } from '../guards/unsaved-changes.guard';

/** Every page needs secrets:manage, which the top-level route in app.routes.ts checks. */
export const secretRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./secret-list/secret-list.component').then((m) => m.SecretListComponent),
  },
  {
    path: 'create',
    loadComponent: () =>
      import('./secret-create/secret-create.component').then((m) => m.SecretCreateComponent),
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: ':id',
    loadComponent: () =>
      import('./secret-show/secret-show.component').then((m) => m.SecretShowComponent),
  },
  {
    path: ':id/edit',
    loadComponent: () =>
      import('./secret-create/secret-create.component').then((m) => m.SecretCreateComponent),
    canDeactivate: [unsavedChangesGuard],
  },
];
