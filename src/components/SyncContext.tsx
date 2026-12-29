"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { useSession } from "next-auth/react";
import { useToast } from "@/components/Toast";
import { postJson } from "@/lib/api";

interface SyncContextType {
  cachedAt: string | null;
  refreshing: boolean;
  handleRefresh: () => Promise<void>;
  registerSyncCallback: (cb: () => void) => void;
  unregisterSyncCallback: (cb: () => void) => void;
}

const SyncContext = createContext<SyncContextType | null>(null);

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSync must be used within SyncProvider");
  return ctx;
}

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession();
  const { showToast } = useToast();
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const callbacksRef = useRef<Set<() => void>>(new Set());

  // Fetch initial cachedAt from lightweight status endpoint
  useEffect(() => {
    if (!session?.user) return;
    (async () => {
      try {
        const res = await fetch("/api/team/status");
        if (res.ok) {
          const data = await res.json();
          if (data.cachedAt) setCachedAt(data.cachedAt);
        }
      } catch {
        // Silently ignore — timestamp will populate after first sync
      }
    })();
  }, [session?.user]);

  const registerSyncCallback = useCallback((cb: () => void) => {
    callbacksRef.current.add(cb);
  }, []);

  const unregisterSyncCallback = useCallback((cb: () => void) => {
    callbacksRef.current.delete(cb);
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const json = await postJson("/api/team/refresh", {}, "Failed to refresh");
      setCachedAt(json.cachedAt ?? new Date().toISOString());
      showToast("Data refreshed from GitHub", "success");

      // Notify all registered page callbacks
      callbacksRef.current.forEach((cb) => cb());
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to refresh data",
        "error"
      );
    } finally {
      setRefreshing(false);
    }
  }, [showToast]);

  return (
    <SyncContext.Provider
      value={{
        cachedAt,
        refreshing,
        handleRefresh,
        registerSyncCallback,
        unregisterSyncCallback,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
}
