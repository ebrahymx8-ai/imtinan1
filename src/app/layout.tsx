import type { Metadata, Viewport } from 'next';
import { Cairo, Tajawal } from 'next/font/google';
import { PwaRouteMemory } from '@/components/PwaRouteMemory';
import './globals.css';

const cairo = Cairo({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-cairo',
  display: 'swap'
});

const tajawal = Tajawal({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '700', '800'],
  variable: '--font-tajawal',
  display: 'swap'
});

export const metadata: Metadata = {
  title: 'امتنان | متتبع العادات اليومية السحابي',
  description:
    'تطبيق امتنان لمتابعة العادات اليومية والمؤقتات التنازلية بتصميم أنثوي أنيق مع إشعارات فورية ومزامنة سحابية ولوحة متابعة الليدر.',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'امتنان',
    statusBarStyle: 'default'
  },
  icons: {
    icon: [
      { url: '/assets/icon.svg', type: 'image/svg+xml' },
      { url: '/assets/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/assets/icon-512.png', sizes: '512x512', type: 'image/png' }
    ],
    apple: [{ url: '/assets/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    shortcut: '/assets/favicon.ico'
  }
};

export const viewport: Viewport = {
  themeColor: '#FFE4EC',
  width: 'device-width',
  initialScale: 1
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} ${tajawal.variable}`}>
      <body>
        <div className="ambient-bg" aria-hidden="true">
          <span className="ambient-blob blob-1" />
          <span className="ambient-blob blob-2" />
          <span className="ambient-blob blob-3" />
        </div>
        <PwaRouteMemory />
        {children}
      </body>
    </html>
  );
}
