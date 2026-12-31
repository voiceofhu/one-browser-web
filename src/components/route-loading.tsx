import { RouteProgressPending } from '@/components/route-progress';
import { Spin } from '@/components/ui/spin';

export function RouteLoading() {
  return (
    <>
      <RouteProgressPending />
      <div className="bg-background flex min-h-0 flex-1 items-center justify-center p-4">
        <Spin size="lg" />
        <span className="sr-only">正在加载…</span>
      </div>
    </>
  );
}
