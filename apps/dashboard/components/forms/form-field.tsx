/**
 * One labelled input with its hint and error, wired for screen readers:
 * - <label htmlFor> ties the text to the input, so clicking the label focuses it and a screen
 *   reader announces "Email, edit text";
 * - aria-invalid marks a field with an error (the Input component also turns it red);
 * - aria-describedby points the input at its hint or error, which a screen reader reads after
 *   the label. Without it, a blind user hears "invalid" but never hears why.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from './password-input';

interface FormFieldProps extends Omit<ComponentProps<'input'>, 'id'> {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
}

export function FormField({ id, label, hint, error, type, ...input }: FormFieldProps): ReactNode {
  const describedBy =
    error !== undefined ? `${id}-error` : hint !== undefined ? `${id}-hint` : undefined;
  const wiring = { id, 'aria-invalid': error !== undefined, 'aria-describedby': describedBy };
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {/* Password fields get a show/hide button; see PasswordInput. */}
      {type === 'password' ? (
        <PasswordInput {...wiring} {...input} />
      ) : (
        <Input {...wiring} type={type} {...input} />
      )}
      {error !== undefined ? (
        <p id={`${id}-error`} className="text-destructive text-sm">
          {error}
        </p>
      ) : hint !== undefined ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
