'use client';

/**
 * A password input with an eye button that shows or hides what was typed.
 *
 * Why: our passwords are long (15+ characters, often a passphrase). Typing that blind invites
 * typos, and a typo at sign-up means an account whose password the member never meant to set.
 * Letting them check it is the recommended fix (NIST SP 800-63B suggests offering it), better
 * than a "type it again" box.
 *
 * The details that matter:
 * - type="button": a plain <button> inside a <form> is a SUBMIT button, so clicking the eye
 *   would send the form half-filled. Base UI's Button (1.9) already defaults to "button"; we
 *   still write it, so the intent survives if this ever becomes a plain <button>. The spec
 *   checks the behaviour (no submit), whoever sets the type.
 * - aria-label changes with the state ("Show password" / "Hide password"), so a screen reader
 *   says what the click will do; the icon alone says nothing to someone who cannot see it.
 * - aria-controls ties the button to the input it changes.
 * - Hidden is always the starting state: a page that opens with the password visible would
 *   show it to anyone looking at the screen.
 */
import { Eye, EyeOff } from 'lucide-react';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type PasswordInputProps = Omit<ComponentProps<'input'>, 'type'> & { readonly id: string };

export function PasswordInput({ id, className, ...input }: PasswordInputProps): ReactNode {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      {/* pr-9 keeps long passwords from running under the button. */}
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        className={`pr-9 ${className ?? ''}`}
        {...input}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-1/2 right-0.5 -translate-y-1/2"
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-controls={id}
        onClick={() => {
          setVisible((shown) => !shown);
        }}
      >
        {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </Button>
    </div>
  );
}
