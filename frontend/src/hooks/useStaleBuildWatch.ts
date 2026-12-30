/**
 * App 壳回到前台时检查线上构建号，发现部署更新则带缓存破坏参数刷新整页。
 *
 * 约束：每次检查需要请求 version.json，用时间门槛节流，避免切回前台/聚焦过于频繁。
 */
import { useEffect, useRef } from 'react';
import { getRunningBuildId, hasNewerBuild } from '@/utils/staleBuild';
import { recoverFromStaleAsset } from '@/utils/preloadReload';

const STALE_BUILD_CHECK_INTERVAL_MS = 60_000;

/** 仅在 enabled 为真（App 壳）时挂载前台恢复检查。 */
export function useStaleBuildWatch(enabled: boolean): void {
  const lastCheckedAtRef = useRef(0);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let cancelled = false;

    const check = () => {
      const now = Date.now();
      if (now - lastCheckedAtRef.current < STALE_BUILD_CHECK_INTERVAL_MS) return;
      lastCheckedAtRef.current = now;
      void hasNewerBuild(getRunningBuildId()).then((stale) => {
        if (!cancelled && stale) recoverFromStaleAsset();
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') check();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', check);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', check);
    };
  }, [enabled]);
}
