'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { isStandalonePwa } from '@/lib/push-client';

export const LAST_ROUTE_STORAGE_KEY = 'imtinan_last_route';
const PWA_BOOTED_SESSION_KEY = 'imtinan_pwa_booted_v1';

export function setSavedLastRoute(route: '/' | '/leader'): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_ROUTE_STORAGE_KEY, route);
    window.sessionStorage.setItem(PWA_BOOTED_SESSION_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

export function PwaRouteMemory() {
  const pathname = usePathname();
  const router = useRouter();
  const didCheckInitialBootRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const cleanPath = pathname === '/leader' ? '/leader' : pathname === '/' ? '/' : null;
    if (!cleanPath) return;

    if (!didCheckInitialBootRef.current) {
      didCheckInitialBootRef.current = true;
      try {
        const alreadyBooted = window.sessionStorage.getItem(PWA_BOOTED_SESSION_KEY) === '1';
        const savedRoute = window.localStorage.getItem(LAST_ROUTE_STORAGE_KEY);
        const params = new URLSearchParams(window.location.search);
        const explicitHome = params.has('home') || params.has('stay');

        window.sessionStorage.setItem(PWA_BOOTED_SESSION_KEY, '1');

        // When launched fresh from Home Screen (standalone PWA), iOS/Android opens start_url ("/").
        // Restore "/leader" automatically if the user was last on "/leader".
        if (
          !alreadyBooted &&
          !explicitHome &&
          isStandalonePwa() &&
          cleanPath === '/' &&
          savedRoute === '/leader'
        ) {
          router.replace('/leader');
          return;
        }
      } catch {
        // Ignore storage errors
      }
    }

    try {
      window.localStorage.setItem(LAST_ROUTE_STORAGE_KEY, cleanPath);
    } catch {
      // Ignore storage errors
    }
  }, [pathname, router]);

  return null;
}
