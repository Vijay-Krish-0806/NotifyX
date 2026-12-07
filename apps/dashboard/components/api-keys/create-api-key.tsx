'use client';

/**
 * Create an API key, then show it ONCE.
 *
 * The API stores only the key's SHA-256 hash, so after this answer nobody, not even NotifyX,
 * can show the key again. The dialog is built around that fact:
 * - a stray click outside does not close it (disablePointerDismissal): losing the key to a
 *   misclick would mean revoking it and starting over;
 * - there is no "x"; the member leaves through an explicit "Done", after a warning;
 * - Copy puts the key on the clipboard, so nobody has to select 70 characters by hand.
 *
 * Where the key lives, and for how long, matters as much as how it is shown:
 * - only in this component's state, while the dialog is open, then it is dropped;
 * - never in the TanStack Query cache: the list is refetched (it has no key field), not
 *   patched with the create answer, and the mutation is reset with gcTime 0, so the
 *   mutation cache keeps no copy either. A secret sitting in a cache outlives the screen
 *   that showed it, and the cache is exactly what devtools and future code read.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { type ReactNode, type SubmitEvent, useState } from 'react';
import { z } from 'zod';
import { FormField } from '@/components/forms/form-field';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { type CreatedApiKey, createApiKey } from '@/lib/api/api-keys';
import { describeFailure, fieldErrorsFromApi } from '@/lib/form-errors';
import { API_KEYS_KEY } from './query-keys';

// The same rule as the API (createApiKeyBodySchema): checked here only to answer instantly;
// the API checks again, because anyone can skip this page and call it directly.
const nameSchema = z
  .string()
  .trim()
  .min(1, 'Give the key a name, for example "Production server"')
  .max(100, 'Use at most 100 characters');

export function CreateApiKey(): ReactNode {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [created, setCreated] = useState<CreatedApiKey | null>(null);

  const create = useMutation({
    mutationFn: createApiKey,
    gcTime: 0,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: API_KEYS_KEY });
    },
  });

  function onSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const parsed = nameSchema.safeParse(name);
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message);
      return;
    }
    setNameError(undefined);
    create.mutate(parsed.data, {
      onSuccess: (key) => {
        setCreated(key);
        setName('');
        // Drops the answer (with the key) from the mutation's state; see the header comment.
        create.reset();
      },
      onError: (error) => {
        setNameError(fieldErrorsFromApi(error, ['name']).name);
      },
    });
  }

  // A field error is shown next to the field; anything else (network, 500) above the button.
  const formError =
    create.isError && nameError === undefined ? describeFailure(create.error) : undefined;

  return (
    <>
      <form
        onSubmit={onSubmit}
        noValidate
        className="flex flex-col gap-3 sm:flex-row sm:items-start"
      >
        <div className="sm:w-80">
          <FormField
            id="api-key-name"
            label="New key name"
            hint="Where it will be used, so you can tell keys apart."
            value={name}
            error={nameError}
            maxLength={100}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </div>
        <Button type="submit" className="sm:mt-6" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create key'}
        </Button>
      </form>
      {formError !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {formError}
        </p>
      )}
      <NewKeyDialog
        created={created}
        onClose={() => {
          setCreated(null);
        }}
      />
    </>
  );
}

function NewKeyDialog({
  created,
  onClose,
}: {
  readonly created: CreatedApiKey | null;
  readonly onClose: () => void;
}): ReactNode {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copyKey(key: string): Promise<void> {
    try {
      // Needs a secure context (https, or 127.0.0.1 in development) and may be refused by the
      // browser; then the member can still select the text in the box.
      await navigator.clipboard.writeText(key);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }

  return (
    <Dialog
      open={created !== null}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) {
          setCopy('idle');
          onClose();
        }
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Copy your new API key</DialogTitle>
          <DialogDescription>
            This is the only time NotifyX shows “{created?.name}”. Store it in your secret manager
            now. If you lose it, revoke it and create a new one.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            readOnly
            aria-label="New API key"
            value={created?.key ?? ''}
            className="font-mono text-xs"
            onFocus={(event) => {
              event.currentTarget.select();
            }}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (created !== null) void copyKey(created.key);
            }}
          >
            <Copy aria-hidden />
            Copy
          </Button>
        </div>
        {/* aria-live: a screen reader announces the result of Copy without moving focus. */}
        <p aria-live="polite" className="text-muted-foreground min-h-5 text-sm">
          {copy === 'copied' && 'Copied to the clipboard.'}
          {copy === 'failed' && 'Could not copy. Select the key and copy it yourself.'}
        </p>
        <DialogFooter>
          <DialogClose render={<Button />}>I have stored the key</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
