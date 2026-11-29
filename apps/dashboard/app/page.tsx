import { redirect } from 'next/navigation';

// The status page is the only page in M1, so the root sends visitors there. Later
// milestones replace this with an overview page.
export default function HomePage(): never {
  redirect('/status');
}
