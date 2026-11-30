import { useCallback, useEffect, useState } from 'react';

export interface BranchNotice { ply: number; removed: number }

export function useBranchUndo<T>() {
  const [branch, setBranch] = useState<BranchNotice & { state: T }>();
  const clear = useCallback(() => setBranch(undefined), []);
  const remember = useCallback((state: T, ply: number, removed: number) => setBranch({ state, ply, removed }), []);
  useEffect(() => {
    if (!branch) return;
    const timeout = window.setTimeout(clear, 6000);
    return () => window.clearTimeout(timeout);
  }, [branch, clear]);
  return {
    branch, clear,
    remember,
    restore: () => {
      clear();
      return branch?.state;
    },
  };
}
