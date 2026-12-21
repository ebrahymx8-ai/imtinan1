'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { isStandalonePwa } from '@/lib/push-client';

export const LAST_ROUTE_STORAGE_KEY = 'imtinan_last_route';
export const LEADER_UNLOCKED_KEY = 'imtinan_leader_unlocked';
export const LEADER_PIN_STORAGE_KEY = 'imtinan_leader_pin';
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

export function clearLeaderPersistence(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEADER_UNLOCKED_KEY);
    window.localStorage.removeItem(LEADER_PIN_STORAGE_KEY);
    window.localStorage.removeItem(LAST_ROUTE_STORAGE_KEY);
    window.sessionStorage.setItem(PWA_BOOTED_SESSION_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

export function shouldAutoRestoreLeaderRoute(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const alreadyBooted = window.sessionStorage.getItem(PWA_BOOTED_SESSION_KEY) === '1';
    if (alreadyBooted) return false;
    const params = new URLSearchParams(window.location.search);
    if (params.has('home') || params.has('stay')) return false;
    const savedRoute = window.localStorage.getItem(LAST_ROUTE_STORAGE_KEY);
    return savedRoute === '/leader' && isStandalonePwa();
  } catch {
    return false;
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
        const shouldRestore = cleanPath === '/' && shouldAutoRestoreLeaderRoute();
        window.sessionStorage.setItem(PWA_BOOTED_SESSION_KEY, '1');
        if (shouldRestore) {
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
