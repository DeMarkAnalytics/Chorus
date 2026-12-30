"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from "react";
import { useRouter } from "@/hooks/use-progress-router";
import {
  authFetch,
  resyncRefreshTokenFromStore,
  purgeDeadSession,
  logout as authLogout,
  clearUserManager,
} from "@/lib/auth-client";
import { clientLogger } from "@/lib/logger-client";

// User info from OIDC
interface UserInfo {
  uuid: string;
  email: string;
  name?: string;
  avatarSeed?: string | null;
}

// Company info from session
interface CompanyInfo {
  uuid: string;
  name: string;
}

// Auth context state
interface AuthContextState {
  user: UserInfo | null;
  company: CompanyInfo | null;
  /** The server's configured public origin, when it has a valid one. */
  publicOrigin?: string;
  loading: boolean;
  /** Logged out or expired. Stays false while the session is only unknown, as after a network failure. */
  sessionEnded: boolean;
  error: string | null;
  logout: () => Promise<void>;
  refreshSession: () => Promise<boolean>;
  applySavedAvatar: (userUuid: string, avatarSeed: string) => void;
  applySavedName: (userUuid: string, name: string) => void;
}

const AuthContext = createContext<AuthContextState | null>(null);
const SESSION_PROBE_TIMEOUT_MS = 10_000;
const UNKNOWN_SESSION_RETRY_MS = 5_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo | null>(null);
  const [company, setCompany] = useState<CompanyInfo | null>(null);
  const [publicOrigin, setPublicOrigin] = useState<string>();
  const [loading, setLoading] = useState(true);
  // True once a probe answered or the session ended; until then the probe is retried.
  const [sessionKnown, setSessionKnown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const avatarSaveRevision = useRef(0);
  const nameSaveRevision = useRef(0);
  const applySavedName = useCallback((userUuid: string, name: string) => {
    if (user?.uuid !== userUuid) return;
    nameSaveRevision.current += 1;
    setUser(current => current?.uuid === userUuid ? { ...current, name } : current);
  }, [user?.uuid]);
  const applySavedAvatar = useCallback((userUuid: string, avatarSeed: string) => {
    if (user?.uuid !== userUuid) return;
    avatarSaveRevision.current += 1;
    setUser(current => current?.uuid === userUuid ? { ...current, avatarSeed } : current);
  }, [user?.uuid]);

  // Handle a genuinely dead session: clear state and route to login.
  // Defined before fetchSession so the 401 path below can call it.
  const handleSessionExpired = useCallback(() => {
    setUser(null);
    setSessionKnown(true);
    setCompany(null);
    setError("Session expired. Please log in again.");
    // The stored refresh token is proven dead; purge it so /login does not retry a doomed recovery.
    void purgeDeadSession();
    router.push("/login");
  }, [router]);

  // The middleware refreshes the access cookie on this request and forgives transient failures,
  // so only a 401 that survives a retry and the recovery means login. Network errors change nothing.
  const fetchSession = useCallback(async (signal: AbortSignal) => {
    const startingAvatarRevision = avatarSaveRevision.current;
    const startingNameRevision = nameSaveRevision.current;
    async function probe() {
      const response = await authFetch("/api/session", { signal });
      signal.throwIfAborted();
      return response;
    }

    try {
      let response = await probe();

      if (response.status === 401) {
        // Retry once — a second middleware refresh chance for transient failures.
        response = await probe();
        if (response.status === 401) {
          // iOS may have purged the cookies: rebuild them from the stored refresh token and probe once more.
          const restored = await resyncRefreshTokenFromStore(signal);
          signal.throwIfAborted();
          if (restored) response = await probe();
        }
        if (response.status === 401) {
          // Genuine session death (survived middleware refresh AND recovery).
          handleSessionExpired();
          return false;
        }
      }

      const data = await response.json();
      signal.throwIfAborted();

      if (data.success) {
        setUser(current => {
          if (!current || current.uuid !== data.data.user.uuid) return data.data.user;
          return {
            ...data.data.user,
            ...(startingAvatarRevision !== avatarSaveRevision.current ? { avatarSeed: current.avatarSeed } : {}),
            ...(startingNameRevision !== nameSaveRevision.current ? { name: current.name } : {}),
          };
        });
        setCompany(data.data.company);
        setPublicOrigin(data.data.publicOrigin);
        setSessionKnown(true);
        return true;
      }
      return false;
    } catch {
      // Network/transient error — do not treat as session death, do not redirect.
      return false;
    }
  }, [handleSessionExpired]);

  // Joins an in-flight probe only if no avatar/name save landed since it started.
  const pendingProbe = useRef<{ promise: Promise<boolean>; revision: string } | null>(null);
  const refreshSession = useCallback(() => {
    const revision = `${avatarSaveRevision.current}:${nameSaveRevision.current}`;
    if (pendingProbe.current?.revision === revision) return pendingProbe.current.promise;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, SESSION_PROBE_TIMEOUT_MS);
    });
    const probe = { revision, promise: Promise.race([fetchSession(controller.signal), deadline]) };
    probe.promise = probe.promise.finally(() => {
      clearTimeout(timer);
      if (pendingProbe.current === probe) pendingProbe.current = null;
    });
    pendingProbe.current = probe;
    return probe.promise;
  }, [fetchSession]);

  useEffect(() => {
    setLoading(true);
    void refreshSession().then(() => setLoading(false));
  }, [refreshSession]);

  useEffect(() => {
    if (loading || sessionKnown) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refreshSession();
    }, UNKNOWN_SESSION_RETRY_MS);
    return () => clearInterval(timer);
  }, [loading, sessionKnown, refreshSession]);

  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      // Only react to bfcache restores; a normal load already ran the init effect.
      if (e.persisted) void refreshSession();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshSession();
    };

    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshSession]);

  // Logout
  const logout = async () => {
    try {
      // Clear backend session
      await fetch("/api/session", { method: "DELETE" });

      // OIDC logout
      await authLogout();

      setUser(null);
      setSessionKnown(true);
      setCompany(null);
      router.push("/login");
    } catch (err) {
      clientLogger.error("Logout error:", err);
      // Clear state and redirect even on error
      clearUserManager();
      router.push("/login");
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        company,
        publicOrigin,
        loading,
        sessionEnded: sessionKnown && !user,
        error,
        logout,
        refreshSession,
        applySavedAvatar,
        applySavedName,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// Hook to use auth context
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

export function useOptionalAuth() {
  return useContext(AuthContext);
}

// Hook to require authentication
export function useRequireAuth() {
  const auth = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!auth.loading && !auth.user) {
      router.push("/login");
    }
  }, [auth.loading, auth.user, router]);

  return auth;
}
