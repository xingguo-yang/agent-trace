import { useEffect, useState } from "react";
import type { Page } from "../shared.ts";

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/" + path, { signal });
  if (!response.ok)
    throw Error(
      response.status === 401 ? "凭据已过期，请重新打开本地启动页" : "无法读取数据，请检查本地服务",
    );
  return response.json();
}

export function useGet<T>(path: string, version = 0) {
  const [state, set] = useState<{ path: string; data?: T; error?: string }>({ path: "" });
  useEffect(() => {
    if (!path) return;
    const c = new AbortController();
    get<T>(path, c.signal)
      .then((data) => {
        if (!c.signal.aborted) set({ path, data });
      })
      .catch((e) => {
        if (!c.signal.aborted) set({ path, error: e.message });
      });
    return () => c.abort();
  }, [path, version]);
  return path === state.path ? state : { path };
}
export function usePages<T>(path: string, version: number) {
  const [limit, setLimit] = useState(1);
  const [state, set] = useState<{ path: string; items: T[]; more: boolean; error?: string }>({
    path: "",
    items: [],
    more: false,
  });
  useEffect(() => setLimit(1), [path]);
  useEffect(() => {
    if (!path) return;
    const c = new AbortController();
    async function load() {
      const items: T[] = [];
      let cursor: number | null = 0;
      for (let i = 0; i < limit && cursor !== null; i++) {
        const result: Page<T> = await get(
          path + (path.includes("?") ? "&" : "?") + "cursor=" + cursor,
          c.signal,
        );
        items.push(...result.items);
        cursor = result.next;
      }
      if (!c.signal.aborted) set({ path, items, more: cursor !== null });
    }
    load().catch((e) => {
      if (!c.signal.aborted) set({ path, items: [], more: false, error: e.message });
    });
    return () => c.abort();
  }, [path, limit, version]);
  return {
    ...state,
    items: state.path === path ? state.items : [],
    loading: state.path !== path,
    load: () => setLimit((v) => v + 1),
  };
}

// Bound parallel decoding when the user expands many inputs at once.
let pending = 0;
const queue: Array<() => void> = [];
export async function body<T>(path: string, signal: AbortSignal) {
  if (pending >= 3) await new Promise<void>((resolve) => queue.push(resolve));
  pending++;
  try {
    signal.throwIfAborted();
    return await get<T>(path, signal);
  } finally {
    pending--;
    queue.shift()?.();
  }
}
