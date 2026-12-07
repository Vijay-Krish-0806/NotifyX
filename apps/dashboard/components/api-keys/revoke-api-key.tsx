'use client';

/**
 * Revoke a key, after a confirmation.
 *
 * Revoking cannot be undone and takes effect on the next request: every server still using the
 * key starts getting 401 at once. That is why it asks first (an alert dialog, which unlike a
 * plain dialog needs an explicit answer) and names the key in the question, so the member
 * revokes the key they meant and not its neighbour in the list.
 *
 * The dialog stays open until the API has answered, then the list is refetched; it never marks
 * the row as revoked on its own. Showing "Revoked" before the API agreed would tell the member a
 * leaked key is dead while it still works.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { type ApiKey, revokeApiKey } from '@/lib/api/api-keys';
import { describeFailure } from '@/lib/form-errors';
import { API_KEYS_KEY } from './query-keys';

export function RevokeApiKey({ apiKey }: { readonly apiKey: ApiKey }): ReactNode {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const revoke = useMutation({
    mutationFn: () => revokeApiKey(apiKey.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: API_KEYS_KEY });
      setOpen(false);
    },
  });

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        // No closing halfway through the request: the member would not know if it worked.
        if (revoke.isPending) return;
        setOpen(next);
        if (!next) revoke.reset();
      }}
    >
      <Button
        variant="outline"
        size="sm"
        aria-label={`Revoke ${apiKey.name}`}
        onClick={() => {
          setOpen(true);
        }}
      >
        Revoke
      </Button>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke “{apiKey.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            Requests with this key ({apiKey.keyPrefix}…) will be refused from now on. This cannot be
            undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {revoke.isError && (
          <p role="alert" className="text-destructive text-sm">
            {describeFailure(revoke.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={revoke.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={revoke.isPending}
            onClick={() => {
              revoke.mutate();
            }}
          >
            {revoke.isPending ? 'Revoking…' : 'Revoke key'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
