/**
 * The root layout: wraps every page. In the App Router, a layout stays mounted while you move
 * between the pages under it, so the query cache (and with it the session) survives
 * navigation. The sidebar lives one level down, in app/(console)/layout.tsx, so the login and
 * sign-up pages do not get it.
 */
import type { Metadata } from 'next';
import { Geist } from 'next/font/google';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Providers } from './providers';
import './globals.css';

// next/font downloads the font at BUILD time and serves it from our own origin, so visitors'
// browsers never contact Google, and there is no layout jump while a web font loads.
const geist = Geist({ subsets: ['latin'], variable: '--font-sans' });

export const metadata: Metadata = {
  title: 'NotifyX',
  description: 'NotifyX developer console',
};

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en" className={cn('font-sans', geist.variable)}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
