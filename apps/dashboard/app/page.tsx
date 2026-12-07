import { redirect } from 'next/navigation';

// No overview page yet, so the root sends visitors to the status page (which asks them to sign
// in first). Later milestones replace this with an overview page.
export default function HomePage(): never {
  redirect('/status');
}
