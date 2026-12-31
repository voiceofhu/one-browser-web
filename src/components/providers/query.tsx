import { useAuthRuntimeCleanup } from '@/features/auth/runtime-cleanup';
import { useRuntimeEvents } from '@/features/browser/runtime/events';
import { useRuntimeSupervisor } from '@/features/browser/runtime/supervisor';
import { useTrayEnvironments } from '@/features/browser/runtime/tray';
import { useChromiumAutoUpdate } from '@/features/browser/status/auto-update';
import { HttpError } from '@/lib/http';
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
// import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { useState } from 'react';

function createQueryClient() {
  let client: QueryClient;

  function refreshAfterDenial(error: unknown) {
    if (
      error instanceof HttpError &&
      (error.status === 401 || error.status === 403)
    ) {
      void client.invalidateQueries(
        { queryKey: ['auth'] },
        { cancelRefetch: false },
      );
    }
  }

  client = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.queryKey[0] !== 'auth') {
          refreshAfterDenial(error);
        }
      },
    }),
    mutationCache: new MutationCache({ onError: refreshAfterDenial }),
    defaultOptions: {
      queries: {
        // 数据缓存时间 (默认 5 分钟)
        staleTime: 5 * 60 * 1000,
        // 数据在内存中的缓存时间 (默认 5 分钟)
        gcTime: 5 * 60 * 1000,
        // 重试次数
        retry: 3,
        // 重试延迟
        retryDelay: (attemptIndex) =>
          Math.min(1000 * 2 ** attemptIndex, 30000),
        // 窗口重新获得焦点时是否重新获取数据
        refetchOnWindowFocus: false,
        // 网络重新连接时是否重新获取数据
        refetchOnReconnect: true,
      },
      mutations: {
        // 重试次数
        retry: 1,
        // 重试延迟
        retryDelay: 1000,
      },
    },
  });

  return client;
}

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  useRuntimeEvents(queryClient);
  useRuntimeSupervisor();
  useTrayEnvironments(queryClient);
  useAuthRuntimeCleanup(queryClient);
  useChromiumAutoUpdate(queryClient);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      {/* {import.meta.env.DEV && (
        <ReactQueryDevtools initialIsOpen={false} />
      )} */}
    </QueryClientProvider>
  );
}
