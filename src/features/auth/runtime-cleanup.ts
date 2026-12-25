import { WEB_SESSION_CHANGED } from '@/features/auth/login-redirect-guard';
import {
  AUTH_SESSION_EXPIRED_EVENT,
  getAuthSessionGeneration,
} from '@/features/auth/session';
import { closeAllProfiles } from '@/features/browser/runtime/api';
import { isTauriRuntime } from '@/lib/desktop';
import type { QueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { useNavigate } from 'react-router-dom';

type AuthSessionExpiredPayload = {
  generation: number;
  message: string;
};

export function useAuthRuntimeCleanup(queryClient: QueryClient) {
  const navigate = useNavigate();
  React.useEffect(() => {
    let cleaningGeneration: number | null = null;
    let cleanupPromise: Promise<void> | null = null;

    const handleAuthSessionExpired = (event: Event) => {
      const payload = (event as CustomEvent<unknown>).detail;
      const generation = isAuthSessionExpiredPayload(payload)
        ? payload.generation
        : getAuthSessionGeneration();
      if (cleaningGeneration === generation) return;

      cleaningGeneration = generation;
      void queryClient.cancelQueries();
      queryClient.clear();
      void navigate('/login', { replace: true });
      if (!isTauriRuntime()) return;

      const previousCleanup = cleanupPromise ?? Promise.resolve();
      const nextCleanup = previousCleanup
        .then(() => closeAllProfiles())
        .then(() => undefined)
        .catch((error) => {
          console.error(
            '[auth-runtime-cleanup] failed to close local browser profiles',
            error,
          );
        });
      const finalCleanup = nextCleanup.finally(() => {
        if (cleanupPromise === finalCleanup) {
          cleanupPromise = null;
        }
      });
      cleanupPromise = finalCleanup;
    };

    window.addEventListener(
      AUTH_SESSION_EXPIRED_EVENT,
      handleAuthSessionExpired,
    );
    return () => {
      window.removeEventListener(
        AUTH_SESSION_EXPIRED_EVENT,
        handleAuthSessionExpired,
      );
    };
  }, [navigate, queryClient]);

  // The query cache outlives the dashboard gate, including on public routes.
  React.useEffect(() => {
    if (isTauriRuntime()) return;
    let leaving = false;
    const reset = (restored: boolean) => {
      if (leaving) return;
      const workspace = queryClient.getQueryCache().find({
        queryKey: ['auth', 'me'],
        exact: false,
        type: 'active',
      });
      if (!workspace) {
        queryClient.removeQueries({ type: 'inactive' });
        return;
      }
      leaving = true;
      queryClient.clear();
      if (restored) window.location.reload();
      else window.location.replace('/dashboard');
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === WEB_SESSION_CHANGED && event.newValue) reset(false);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) reset(true);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [queryClient]);
}

function isAuthSessionExpiredPayload(
  payload: unknown,
): payload is AuthSessionExpiredPayload {
  if (!payload || typeof payload !== 'object') return false;
  const value = payload as Partial<AuthSessionExpiredPayload>;
  return (
    typeof value.generation === 'number' && typeof value.message === 'string'
  );
}
