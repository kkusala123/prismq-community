import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { PublicUser } from '../../shared/types.js';
import { ApiError, apiFetch, getAuthToken, setAuthToken } from './api';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface AuthContextValue {
  user: PublicUser | null;
  loading: boolean;
  login: (account: string, password: string) => Promise<void>;
  register: (payload: {
    username: string;
    email: string;
    password: string;
    nickname?: string;
    emailCode?: string;
  }) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  canInstallPwa: boolean;
  isStandalonePwa: boolean;
  installPwa: () => Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unsupported'>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const USAGE_LEADER_KEY = 'prismq_usage_leader';
const LEADER_TTL_MS = 6000;
const IDLE_GENERAL_MS = 120 * 1000;
const IDLE_STUDY_MS = 180 * 1000;

interface UsageBuckets {
  general: number;
  practice: number;
  exam: number;
}

function makeClientEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveUsageMode(pathname: string): keyof UsageBuckets {
  if (pathname.startsWith('/practice')) return 'practice';
  if (pathname.startsWith('/exam/join')) return 'exam';
  return 'general';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const bucketsRef = useRef<UsageBuckets>({ general: 0, practice: 0, exam: 0 });
  const tabIdRef = useRef<string>(makeClientEventId());
  const lastTickAtRef = useRef<number>(Date.now());
  const lastActivityAtRef = useRef<number>(Date.now());
  const flushFnRef = useRef<((keepalive: boolean) => void) | null>(null);

  const refreshUser = useCallback(async () => {
    const token = getAuthToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ user: PublicUser }>('/api/auth/me');
      setUser(data.user);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setAuthToken(null);
        setUser(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    if (!user?.id) {
      bucketsRef.current = { general: 0, practice: 0, exam: 0 };
      flushFnRef.current = null;
      return;
    }

    const tabId = tabIdRef.current;
    lastTickAtRef.current = Date.now();
    lastActivityAtRef.current = Date.now();

    const tryAcquireLeaderLease = (force = false): boolean => {
      const now = Date.now();
      try {
        const raw = localStorage.getItem(USAGE_LEADER_KEY);
        if (raw && !force) {
          const parsed = JSON.parse(raw) as { tabId?: string; expiresAt?: number };
          if (parsed.tabId && parsed.tabId !== tabId && Number(parsed.expiresAt ?? 0) > now) {
            return false;
          }
        }
        localStorage.setItem(
          USAGE_LEADER_KEY,
          JSON.stringify({ tabId, expiresAt: now + LEADER_TTL_MS })
        );
        return true;
      } catch {
        return true;
      }
    };

    const releaseLeaderLease = () => {
      try {
        const raw = localStorage.getItem(USAGE_LEADER_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as { tabId?: string };
        if (parsed.tabId === tabId) {
          localStorage.removeItem(USAGE_LEADER_KEY);
        }
      } catch {
        // 忽略存储异常
      }
    };

    const markActivity = () => {
      const now = Date.now();
      if (now - lastActivityAtRef.current > 1000) {
        lastActivityAtRef.current = now;
      }
      if (document.visibilityState === 'visible') {
        tryAcquireLeaderLease(true);
      }
    };

    const sumBuckets = (b: UsageBuckets) => b.general + b.practice + b.exam;

    const handleHeartbeatResponse = (data: {
      todayActiveSeconds?: number;
      totalActiveSeconds?: number;
      sharedBankUpdateCount?: number;
    } | null) => {
      if (!data) return;
      if (
        typeof data.totalActiveSeconds === 'number' ||
        typeof data.todayActiveSeconds === 'number'
      ) {
        setUser((prev) =>
          prev
            ? {
                ...prev,
                ...(typeof data.totalActiveSeconds === 'number'
                  ? { totalActiveSeconds: data.totalActiveSeconds }
                  : {}),
                ...(typeof data.todayActiveSeconds === 'number'
                  ? { todayActiveSeconds: data.todayActiveSeconds }
                  : {}),
              }
            : prev
        );
      }
      if (Number(data.sharedBankUpdateCount ?? 0) > 0) {
        window.dispatchEvent(
          new CustomEvent('ksb:shared-bank-updates', {
            detail: { count: Number(data.sharedBankUpdateCount) },
          })
        );
      }
    };

    const restoreBuckets = (snapshot: UsageBuckets) => {
      const cur = bucketsRef.current;
      cur.general = Math.min(120, cur.general + snapshot.general);
      cur.practice = Math.min(120, cur.practice + snapshot.practice);
      cur.exam = Math.min(120, cur.exam + snapshot.exam);
    };

    const flushHeartbeat = (keepalive: boolean) => {
      const token = getAuthToken();
      const snapshot: UsageBuckets = {
        general: Math.min(180, Math.round(bucketsRef.current.general)),
        practice: Math.min(180, Math.round(bucketsRef.current.practice)),
        exam: Math.min(180, Math.round(bucketsRef.current.exam)),
      };
      const total = sumBuckets(snapshot);
      if (!token || total <= 0) return;

      bucketsRef.current = { general: 0, practice: 0, exam: 0 };
      const pathname = window.location.pathname;
      const payload = {
        deltaSeconds: total,
        mode: resolveUsageMode(pathname),
        buckets: snapshot,
        clientEventId: makeClientEventId(),
        path: pathname,
      };

      if (keepalive) {
        void fetch('/api/auth/heartbeat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => undefined);
      } else {
        void apiFetch<{
          todayActiveSeconds?: number;
          totalActiveSeconds?: number;
          sharedBankUpdateCount?: number;
        }>('/api/auth/heartbeat', {
          method: 'POST',
          json: payload,
        })
          .then(handleHeartbeatResponse)
          .catch(() => {
            // 弱网失败回退秒数，待下轮合并补偿
            restoreBuckets(snapshot);
          });
      }
    };

    flushFnRef.current = flushHeartbeat;

    // 首次登录/进入时抢占一次心跳以拉取当日时长与共享题库更新提醒
    if (document.visibilityState === 'visible') {
      tryAcquireLeaderLease(true);
    }

    const tickTimer = window.setInterval(() => {
      const now = Date.now();
      const elapsedSec = Math.min(5, Math.max(0, (now - lastTickAtRef.current) / 1000));
      lastTickAtRef.current = now;

      if (document.visibilityState !== 'visible') return;
      if (!tryAcquireLeaderLease(false)) return;

      const mode = resolveUsageMode(window.location.pathname);
      const idleLimit = mode === 'general' ? IDLE_GENERAL_MS : IDLE_STUDY_MS;
      if (now - lastActivityAtRef.current > idleLimit) {
        return;
      }

      bucketsRef.current[mode] += elapsedSec;
      if (sumBuckets(bucketsRef.current) >= 30) {
        flushHeartbeat(false);
      }
    }, 1000);

    const onFocus = () => {
      lastTickAtRef.current = Date.now();
      markActivity();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (sumBuckets(bucketsRef.current) >= 1) {
          flushHeartbeat(true);
        }
        releaseLeaderLease();
      } else {
        lastTickAtRef.current = Date.now();
        markActivity();
      }
    };
    const onPageHide = () => {
      if (sumBuckets(bucketsRef.current) >= 1) {
        flushHeartbeat(true);
      }
      releaseLeaderLease();
    };

    const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    for (const evt of activityEvents) {
      window.addEventListener(evt, markActivity, { passive: true });
    }
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(tickTimer);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, markActivity);
      }
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      releaseLeaderLease();
      flushFnRef.current = null;
      bucketsRef.current = { general: 0, practice: 0, exam: 0 };
    };
  }, [user?.id]);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as unknown as { standalone?: boolean }).standalone);
    setIsStandalonePwa(standalone);

    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const login = async (account: string, password: string) => {
    const data = await apiFetch<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      json: { account, password },
    });
    setAuthToken(data.token);
    setUser(data.user);
  };

  const register = async (payload: {
    username: string;
    email: string;
    password: string;
    nickname?: string;
    emailCode?: string;
  }) => {
    const data = await apiFetch<{ token: string; user: PublicUser }>('/api/auth/register', {
      method: 'POST',
      json: payload,
    });
    setAuthToken(data.token);
    setUser(data.user);
  };

  const logout = () => {
    flushFnRef.current?.(true);
    setAuthToken(null);
    setUser(null);
  };

  const installPwa = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return choice.outcome;
    }
    const isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent);
    if (isIos) return 'ios-guide';
    return 'unsupported';
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        register,
        logout,
        refreshUser,
        canInstallPwa: Boolean(deferredPrompt),
        isStandalonePwa,
        installPwa,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
