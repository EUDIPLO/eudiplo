import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  forwardRef,
  inject,
  Input,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  type AbstractControl,
  type ControlValueAccessor,
  FormControl,
  NG_VALIDATORS,
  NG_VALUE_ACCESSOR,
  ReactiveFormsModule,
  type ValidationErrors,
  type Validator,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';

import { readCertificateFiles } from '../certificate-files';
import {
  certificateChainValidator,
  type CertificateFormat,
  type CertificateMode,
  certificateValidator,
  normalizeCertificates,
} from '../certificate-validator';

/** Far more than any certificate chain; a larger file is not read. */
const MAX_FILE_BYTES = 1024 * 1024;

let nextId = 0;

/**
 * A field for an X.509 certificate, or a chain of them, that takes PEM, base64
 * DER or certificate files (.pem, .crt, .cer, .der). Bind it with
 * `formControl`, `formControlName` or `ngModel`. It validates what was
 * entered, and while that is valid the bound control gets it in the form the
 * field sends (see `mode` and `format`), whichever form was entered; otherwise
 * the control gets the text as it is and shows why it is not accepted. A
 * file that cannot be read makes the control invalid until the text changes.
 * A `server` error on the control, as `showIssuesAtFields` sets it, is shown
 * first. `mode` and `format` are fixed per field.
 */
@Component({
  selector: 'app-certificate-input',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatTooltipModule,
    ReactiveFormsModule,
  ],
  templateUrl: './certificate-input.component.html',
  styleUrl: './certificate-input.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => CertificateInputComponent),
      multi: true,
    },
    {
      provide: NG_VALIDATORS,
      useExisting: forwardRef(() => CertificateInputComponent),
      multi: true,
    },
  ],
})
export class CertificateInputComponent implements ControlValueAccessor, Validator {
  @Input({ required: true }) label!: string;
  /** One certificate, or a chain of them, such as a leaf followed by its issuers. */
  @Input() mode: CertificateMode = 'single';
  /** The form the control gets one certificate in; a chain is always PEM. */
  @Input() format: CertificateFormat = 'base64Der';
  /** What the field is for, said before which forms it takes. */
  @Input() hint = '';
  /** The message for an empty field whose control is required. */
  @Input() requiredMessage = 'Enter the certificate.';
  @Input() rows = 4;
  /** The ID of the text area; its file input has this ID followed by `-file`. */
  @Input() inputId = `certificate-input-${nextId++}`;
  /** Why the field cannot be changed while its control is disabled, shown on the file button. */
  @Input() disabledReason = 'This field cannot be changed';

  /** The text as entered; the bound control gets it normalized. */
  readonly text = new FormControl('', { nonNullable: true });
  /** Why the chosen file was not read, until the text changes. */
  fileError = '';

  private readonly defaultErrorState = inject(ErrorStateMatcher);
  private readonly changeDetector = inject(ChangeDetectorRef);
  /** The bound control, as the forms API passes it to `validate`. */
  private control?: AbstractControl;

  /** The text area shows the error state of the bound control, by the app's rule. */
  readonly errorStateMatcher: ErrorStateMatcher = {
    isErrorState: (_control, form) =>
      !!this.fileError || this.defaultErrorState.isErrorState(this.control ?? null, form),
  };

  constructor() {
    this.text.valueChanges.pipe(takeUntilDestroyed()).subscribe((text) => {
      this.fileError = '';
      this.onChange(normalizeCertificates(text, this.mode, this.format) ?? text);
    });
  }

  get multiple(): boolean {
    return this.mode === 'chain';
  }

  get required(): boolean {
    return !!this.control?.hasValidator(Validators.required);
  }

  get disabled(): boolean {
    return this.text.disabled;
  }

  get hintText(): string {
    const forms = this.multiple
      ? 'PEM, Base64 DER or certificate files.'
      : 'PEM, Base64 DER or a certificate file.';
    return this.hint ? `${this.hint} ${forms}` : forms;
  }

  get fileButtonText(): string {
    return this.multiple ? 'Load Certificate Files' : 'Load Certificate File';
  }

  /** The message under the field: why the file or the value is not accepted. */
  get errorMessage(): string {
    if (this.fileError) return this.fileError;
    const control = this.control;
    if (!control) return '';
    const server: unknown = control.getError('server');
    if (typeof server === 'string') return server;
    if (control.hasError('required')) return this.requiredMessage;
    if (control.hasError('multipleCertificates')) {
      return 'Enter only one certificate, not a chain.';
    }
    if (control.hasError('certificate')) {
      return this.multiple
        ? 'Enter X.509 certificates as PEM or Base64 DER, or load certificate files.'
        : 'Enter one X.509 certificate as PEM or Base64 DER, or load a certificate file.';
    }
    return '';
  }

  validate(control: AbstractControl): ValidationErrors | null {
    this.control = control;
    if (this.fileError) return { file: this.fileError };
    return this.multiple ? certificateChainValidator(control) : certificateValidator(control);
  }

  registerOnValidatorChange(fn: () => void): void {
    this.onValidatorChange = fn;
  }

  writeValue(value: unknown): void {
    this.text.setValue(typeof value === 'string' ? value : '', { emitEvent: false });
    this.fileError = '';
    // A value set in code shows here and in an OnPush parent that reads the control.
    this.changeDetector.markForCheck();
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    if (disabled) this.text.disable({ emitEvent: false });
    else this.text.enable({ emitEvent: false });
  }

  markTouched(): void {
    this.onTouched();
  }

  /** Fills the field with the certificates of the chosen files, in their order. */
  async loadFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    // The same file can be chosen again after the field was edited.
    input.value = '';
    if (!files.length || this.disabled) return;
    const tooLarge = files.find((file) => file.size > MAX_FILE_BYTES);
    if (tooLarge) {
      this.setFileError(
        `${tooLarge.name} is larger than 1 MiB, which no certificate file is. Choose another file or edit the field.`
      );
    } else {
      try {
        this.text.setValue(await readCertificateFiles(files));
      } catch (error) {
        console.error('Reading certificate files failed', error);
        this.setFileError(
          `${files.map((file) => file.name).join(', ')} could not be read. Choose another file or edit the field.`
        );
      }
    }
    this.onTouched();
    // Read after the change event's check, so this page and its parents are checked again.
    this.changeDetector.markForCheck();
  }

  /** Shows why a file was not read and keeps the form from saving until the text changes. */
  private setFileError(message: string): void {
    this.fileError = message;
    this.onValidatorChange();
  }

  private onChange: (value: string) => void = () => {};
  private onTouched: () => void = () => {};
  private onValidatorChange: () => void = () => {};
}
