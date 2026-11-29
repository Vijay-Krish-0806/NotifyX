/**
 * The root layout: wraps every page. In the App Router, a layout stays mounted while you move
 * between the pages under it, so the sidebar and the query cache survive navigation.
 */
import type { Metadata } from 'next';
import { Geist } from 'next/font/google';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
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
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
