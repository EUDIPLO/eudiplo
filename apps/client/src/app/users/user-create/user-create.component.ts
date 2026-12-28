import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type FormGroup } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { JwtService } from '../../services/jwt.service';
import { UserService } from '../user.service';
import { type RoleOption, roleChoices } from '../../services/role-grants';
import { getApiErrorMessage } from '../../utils/error-message';
import { RoleLockNoticeComponent } from '../../common/role-lock-notice.component';
import { LoadErrorComponent } from '../../common/load-error.component';
import { UserTemporaryPasswordDialogComponent } from '../user-temporary-password-dialog/user-temporary-password-dialog.component';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { showFieldsToFix } from '../../common/field-to-fix.util';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { RoleIncludesPipe } from '../../common/role-includes.pipe';
import { DocsLinkComponent } from '../../docs/docs-link.component';

@Component({
  selector: 'app-user-create',
  imports: [
    RoleIncludesPipe,
    ReactiveFormsModule,
    MatCardModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatSelectModule,
    RouterModule,
    MatTooltipModule,
    MatCheckboxModule,
    RoleLockNoticeComponent,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './user-create.component.html',
  styleUrl: './user-create.component.scss',
})
export class UserCreateComponent implements OnInit, PageWithUnsavedChanges {
  private readonly jwtService = inject(JwtService);
  private readonly userService = inject(UserService);

  userForm: FormGroup;
  isSubmitting = false;
  /**
   * Roles available for selection: the roles the signed-in caller may grant,
   * plus the other roles of the edited user, which stay selected and cannot
   * be changed.
   */
  roleOptions: RoleOption[] = [];
  /** Explains which roles the caller can grant */
  grantHint = '';
  /** Roles of the edited user that the caller neither holds nor may grant */
  unmanageableRoles: string[] = [];
  loaded = false;
  /** While the user to edit loads; the form waits for it. */
  loading = false;
  /** Set when the user to edit could not be loaded; the form stays hidden. */
  loadError = '';
  id?: string | null;
  /**
   * Whether other applications may use the Keycloak account: it is not marked
   * as created by EUDIPLO, and the backend refuses to enable or disable it.
   */
  accountLocked = false;
  /** Username of the edited user, which the back link names. */
  username = '';

  /** Where focus goes after a successful retry removed the error card with its Retry button. */
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Holds the fields; Save focuses the first invalid one. */
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;
  private readonly injector = inject(Injector);

  constructor(
    private readonly fb: FormBuilder,
    private readonly dialog: MatDialog,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly route: ActivatedRoute
  ) {
    this.userForm = this.fb.group({
      // The backend trims the username, so only spaces count as empty
      username: ['', [Validators.required, Validators.pattern(/\S/)]],
      enabled: [true],
      roles: [[], [Validators.required]],
    });

    this.roleOptions = roleChoices(this.jwtService.getRoles()).options;
    this.grantHint = this.jwtService.grantHint();
  }

  ngOnInit(): void {
    this.id = this.route.snapshot.paramMap.get('id');
    if (this.id) {
      this.loaded = true;
      void this.load(this.id);
    }
  }

  /** Loads the user again after a failed load. */
  retryLoad(): void {
    void this.load(this.id!);
  }

  private async load(id: string): Promise<void> {
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadError = '';
    try {
      const user = await this.userService.getById(id);
      if (!user) {
        this.snackBar.open('User not found', 'Close', { duration: 3000 });
        this.router.navigate(['../..'], { relativeTo: this.route });
        return;
      }

      this.userForm.patchValue(user);
      this.username = user.username;
      this.userForm.get('username')?.disable();
      this.accountLocked = !user.createdByEudiplo;
      if (this.accountLocked) {
        this.userForm.get('enabled')?.disable();
      }
      const choices = roleChoices(this.jwtService.getRoles(), user.roles ?? []);
      this.roleOptions = choices.options;
      this.unmanageableRoles = choices.unmanageable;
      if (this.unmanageableRoles.length > 0) {
        this.userForm.disable();
      }
    } catch (error) {
      this.loadError = getApiErrorMessage(error, 'Failed to load user');
    } finally {
      this.loading = false;
    }
    if (retrying && !this.loadError) {
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    }
  }

  /** Save stays focusable while it cannot be used, so its tooltip says why. */
  get saveTooltip(): string {
    if (this.isSubmitting) return 'Saving the user…';
    if (this.unmanageableRoles.length > 0) {
      return 'You cannot change this user: it has roles you neither hold nor may grant';
    }
    return '';
  }

  async onSubmit(): Promise<void> {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.isSubmitting || this.unmanageableRoles.length > 0) return;
    if (this.userForm.invalid) {
      showFieldsToFix(this.userForm, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
      });
      return;
    }
    this.isSubmitting = true;

    try {
      const payload = this.userForm.getRawValue();

      if (this.loaded) {
        // Left out, as the value may have changed in Keycloak since it was loaded.
        if (this.accountLocked) delete payload.enabled;
        await this.userService.update(this.id!, payload);
        this.userForm.markAsPristine();
        this.snackBar.open('User updated successfully', 'Close', { duration: 3000 });
        await this.router.navigate(['..'], { relativeTo: this.route });
      } else {
        const created = await this.userService.create(payload);
        this.userForm.markAsPristine();
        const temporaryPassword = created?.temporaryPassword;
        if (temporaryPassword) {
          const dialogRef = this.dialog.open(UserTemporaryPasswordDialogComponent, {
            data: {
              username: created?.username || payload.username,
              temporaryPassword,
            },
            width: '500px',
            disableClose: true,
          });

          dialogRef.afterClosed().subscribe(() => {
            this.router.navigate(['..'], { relativeTo: this.route });
          });
        } else {
          this.snackBar.open('User created successfully', 'Close', { duration: 3000 });
          await this.router.navigate(['..'], { relativeTo: this.route });
        }
      }
    } catch (error) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, `Failed to ${this.loaded ? 'update' : 'create'} user`)
      );
    } finally {
      this.isSubmitting = false;
    }
  }

  hasUnsavedChanges(): boolean {
    return this.userForm.dirty;
  }

  onCancel(): void {
    this.router.navigate(['../'], { relativeTo: this.route });
  }
}
