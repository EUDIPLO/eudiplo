import { ChangeDetectionStrategy, Component, ElementRef, Inject, ViewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule, type ValidationErrors } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MonacoEditorModule } from 'ngx-monaco-editor-v2';
import { EditorComponent } from '../../../../utils/editor/editor.component';
import { SchemaValidation } from '../../../../utils/schemas';
import { copyToClipboard } from '../../../../utils/copy-to-clipboard';
import { openErrorSnackBar } from '../../../../utils/error-snackbar';
import { focusField } from '../../../../common/field-to-fix.util';
import {
  imageFileNames,
  importAdvice,
  readConfigDocument,
  type JsonViewResource,
} from '../../../../config-portability/config-document-json';
import type { SettingsNotInForm } from '../../../../config-portability/settings-not-in-form';
import { JwtService } from '../../../../services/jwt.service';

export interface JsonViewDialogData {
  title: string;
  jsonData: any;
  readonly?: boolean;
  schema: SchemaValidation;
  /**
   * Saves the applied JSON before the dialog closes, and resolves to whether it was saved. When
   * it was not, the dialog stays open with the edited JSON; the caller says why, or resolves to
   * the reason, for example the backend's refusal, which the dialog shows under the editor until
   * the JSON changes. Without it, Apply Changes closes the dialog with the JSON and the caller
   * saves it.
   */
  save?: (json: unknown) => Promise<boolean | string>;
  /**
   * Why the parsed JSON cannot be applied, in words the schema's errors cannot give, or undefined.
   * Runs before the schema check and is shown under the editor like a refused save.
   */
  check?: (json: unknown) => string | undefined;
  /**
   * What the JSON configures. With it, the editor also takes the configuration document of such a
   * resource, the file "Download configuration" saves, and shows its `spec` instead.
   */
  resource?: JsonViewResource;
  /** The settings in the JSON the caller's form cannot hold; the dialog names them. */
  settingsNotInForm?: SettingsNotInForm;
}

@Component({
  selector: 'app-json-view-dialog',
  standalone: true,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatTabsModule,
    MatTooltipModule,
    MatSnackBarModule,
    ReactiveFormsModule,
    MonacoEditorModule,
    EditorComponent,
  ],
  templateUrl: './json-view-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './json-view-dialog.component.scss',
})
export class JsonViewDialogComponent {
  jsonControl = new FormControl('');
  formattedJson: string;
  /** True while `data.save` runs; the dialog cannot be closed or applied again meanwhile. */
  saving = false;
  /** Why the last save was refused, shown under the editor until the JSON changes. */
  private refusal?: { reason: string; json: unknown };
  /** The editor's errors, with the refusal of the last save while the JSON is unchanged. */
  editorErrors: ValidationErrors | null = null;
  /** Why the configuration document in the editor cannot be used, while it is there. */
  documentProblem = '';
  /** What happened to the configuration document just pasted, until its settings change. */
  private documentNotes: string[] = [];
  /** The placeholders of the last configuration document. */
  private placeholders: string[] = [];
  /** What to know about the settings in the editor before they are applied. */
  notes: string[] = [];

  editorOptions = {
    language: 'json',
  };

  /** Apply Changes moves focus here when the JSON cannot be applied. */
  @ViewChild('jsonEditor', { read: ElementRef })
  private readonly jsonEditor?: ElementRef<HTMLElement>;

  constructor(
    public dialogRef: MatDialogRef<JsonViewDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: JsonViewDialogData,
    private snackBar: MatSnackBar,
    private jwt: JwtService
  ) {
    this.formattedJson = JSON.stringify(data.jsonData, null, 2);
    this.jsonControl.setValue(this.formattedJson);
    if (data.readonly) {
      this.jsonControl.disable();
    }
    // The control belongs to the dialog, so the subscription ends with it. One object per
    // change keeps the binding stable between change detection passes.
    this.jsonControl.valueChanges.subscribe((value: unknown) => this.readEditedJson(value));
    this.jsonControl.statusChanges.subscribe(() => this.updateEditorErrors());
    this.updateEditorErrors();
  }

  /**
   * Replaces a pasted configuration document with its settings, so that the schema checks them and
   * not the document around them. The editor's value is the parsed JSON, or text that is none.
   */
  private readEditedJson(value: unknown): void {
    const { resource } = this.data;
    if (!resource) return;
    const reading = readConfigDocument(value, resource, this.jwt.canUseConfigPortability());
    this.documentProblem = reading?.problem ?? '';
    this.documentNotes = [];
    if (reading && reading.problem === undefined) {
      this.placeholders = reading.placeholders;
      // This reads the settings as a change of their own, before the notes below.
      this.jsonControl.setValue(JSON.stringify(reading.spec, null, 2));
      this.documentNotes = reading.notes;
      this.updateNotes(reading.spec);
    } else if (reading) {
      this.notes = [];
    } else if (value && typeof value === 'object') {
      this.updateNotes(value);
    }
    // JSON that does not parse is being edited: the notes about its settings stay.
  }

  private updateNotes(settings: Record<string, any>): void {
    this.notes = [...this.documentNotes];
    const text = JSON.stringify(settings);
    const placeholders = this.placeholders.filter((placeholder) => text.includes(placeholder));
    if (placeholders.length) {
      this.notes.push(
        `Replace ${placeholders.join(', ')} with the value: only files in the config folder have placeholders filled in.`
      );
    }
    const images = imageFileNames(settings);
    if (images.length) {
      this.notes.push(
        `Images are named by file name (${images.join(', ')}). An image that is not uploaded in this tenant is left out when you save.`
      );
    }
    const ignored = this.data.settingsNotInForm?.(settings) ?? [];
    if (ignored.length) {
      const them = ignored.length === 1 ? 'it' : 'them';
      const advice = importAdvice('a configuration file', this.jwt.canUseConfigPortability());
      this.notes.push(
        `This page cannot set ${ignored.join(', ')}, so Apply Changes ignores ${them}. To set ${them}, use the API or ${advice}.`
      );
    }
  }

  private updateEditorErrors(): void {
    if (this.documentProblem) {
      // Shown above the editor. The schema describes the settings, so its errors about the
      // document around them would mislead.
      this.editorErrors = null;
      return;
    }
    this.editorErrors =
      this.refusal && this.refusal.json === this.jsonControl.value
        ? { ...this.jsonControl.errors, refused: this.refusal.reason }
        : this.jsonControl.errors;
  }

  /** Copies what the editor shows, including the user's edits. */
  async copyJson(): Promise<void> {
    const value: unknown = this.jsonControl.value;
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);
    await copyToClipboard(
      this.snackBar,
      text,
      'JSON copied to clipboard',
      'Could not copy the JSON. Select it in the editor and copy it by hand.'
    );
  }

  cancel(): void {
    this.dialogRef.close();
  }

  async save(): Promise<void> {
    if (this.saving) return;
    const refusal = this.checkProblem();
    if (refusal) {
      this.showRefusal(refusal);
      return;
    }
    const problem = this.jsonProblem();
    if (problem) {
      this.jsonControl.markAsTouched();
      openErrorSnackBar(this.snackBar, problem);
      if (this.jsonEditor) focusField(this.jsonEditor.nativeElement);
      return;
    }
    if (!this.jsonControl.valid || !this.jsonControl.value) return;
    let json: unknown;
    try {
      const value: unknown = this.jsonControl.value;
      json = typeof value === 'string' ? JSON.parse(value) : value;
    } catch {
      this.snackBar.open('Invalid JSON format', 'OK', { duration: 3000 });
      return;
    }
    if (this.data.save && !(await this.saved(this.data.save, json))) return;
    this.dialogRef.close(json);
  }

  /** Whether `save` took `json`; shows its refusal under the editor. */
  private async saved(
    save: (json: unknown) => Promise<boolean | string>,
    json: unknown
  ): Promise<boolean> {
    this.saving = true;
    let saved: boolean | string;
    try {
      saved = await save(json);
    } finally {
      this.saving = false;
    }
    if (typeof saved !== 'string') return saved;
    this.showRefusal(saved);
    return false;
  }

  /** Shows why the JSON in the editor cannot be saved under the editor, and moves focus there. */
  private showRefusal(reason: string): void {
    this.refusal = { reason, json: this.jsonControl.value };
    this.updateEditorErrors();
    if (this.jsonEditor) focusField(this.jsonEditor.nativeElement);
  }

  /** What `data.check` says about the JSON in the editor, when it parses. */
  private checkProblem(): string | undefined {
    const value: unknown = this.jsonControl.value;
    if (!this.data.check || !value) return undefined;
    try {
      return this.data.check(typeof value === 'string' ? JSON.parse(value) : value);
    } catch {
      return undefined;
    }
  }

  /** Why the JSON in the editor cannot be applied, as the editor says under it; '' when it can. */
  private jsonProblem(): string {
    if (this.documentProblem) return this.documentProblem;
    const errors = this.jsonControl.errors;
    if (errors?.['invalidJson']) return 'Fix the JSON first: it is not valid JSON.';
    if (errors?.['invalidSchema']) return `Fix the JSON first: ${errors['invalidSchema']}`;
    if (!this.jsonControl.value) return 'Enter the JSON to apply.';
    return '';
  }
}
