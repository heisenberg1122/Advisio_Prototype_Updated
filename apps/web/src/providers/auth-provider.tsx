import { evaluationIdentityGeneration, evaluationIdentityIsCurrent } from "@/lib/evaluation-identity";
import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from "react";
import { apiClient, ApiError } from "@/lib/api-client";
import { clearGoogleOnboardingSession, storeGoogleOnboardingSession, type GoogleOnboardingSession } from "@/lib/google-onboarding";
import { clearOfflineStorage, loadOfflineSession } from "@/lib/offline/store";
import { setOfflineOnly } from "@/lib/offline/access";
import { SESSION_REJECTED } from "@/lib/offline/cache";

export interface UserProfile {
  id: string;
  universityId: string;
  email: string;
  firstName: string;
  middleName?: string | null;
  lastName: string;
  college?: { id: string; name: string; code: string } | null;
  program?: { id: string; name: string; code: string } | null;
  appearancePreference?: "LIGHT" | "DARK" | "SYSTEM";
  colorThemePreference?: "DEFAULT_ADVISIO" | "COLLEGE_PROGRAM" | "COLLEGE_SOFT";
  headingFontPreference?: "STANDARD" | "SERIF";
  roles: string[];
  permissions: string[];
  primaryCollegeId?: string | null;
  collegeMemberships?: { college: { id: string; name: string; code: string }; program?: { id: string; name: string; code: string } | null; roleNames: string[] }[];
}

export interface AuthContextType {
  user: UserProfile | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  sessionError: string | null;
  retrySession: () => void;
  refreshUser: () => Promise<UserProfile | null>;
  login: (email: string, password?: string) => Promise<{ success: boolean; user?: UserProfile; role?: string; error?: string }>;
  loginWithGoogle: (credential: string) => Promise<{ success: boolean; user?: UserProfile; role?: string; needsAcademicSetup?: boolean; error?: string }>;
  register: (payload: any) => Promise<{ success: boolean; isPending?: boolean; message?: string; user?: any; onboardingToken?: string | null; error?: string }>;
  logout: () => void;
  isSwitchingCollege: boolean;
  isOfflineSession?: boolean;
  switchCollege: (collegeId: string) => Promise<UserProfile>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(() => {
    return typeof window !== "undefined" ? localStorage.getItem("advisio_token") : null;
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isSwitchingCollege, setIsSwitchingCollege] = useState(false);
  const [offlineExpiresAt, setOfflineExpiresAt] = useState(0);
  const isOfflineSession = offlineExpiresAt > 0;

  const verifiedOnline = (profile?: UserProfile) => {
    setOfflineOnly(false); setOfflineExpiresAt(0);
    if (profile && !profile.roles.some((role) => ["RESEARCHER", "STUDENT"].includes(role.toUpperCase()))) {
      void clearOfflineStorage().catch(() => {});
    }
  };
  const forgetOffline = () => { void clearOfflineStorage().catch(() => {}); verifiedOnline(); };

  useEffect(() => {
    if (!offlineExpiresAt) return;
    const timer = window.setTimeout(() => {
      setUser(null); setSessionError("Offline access has expired. Reconnect and sign in to continue.");
    }, Math.max(0, offlineExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [offlineExpiresAt]);

  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const hydratedToken = useRef<string | null>(null);
  useEffect(() => {
    const rejected = () => {
      localStorage.removeItem("advisio_token");
      setToken(null); setUser(null); hydratedToken.current = null; setSessionError(null); verifiedOnline();
    };
    window.addEventListener(SESSION_REJECTED, rejected);
    return () => window.removeEventListener(SESSION_REJECTED, rejected);
  }, []);
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== "advisio_token") return;
      forgetOffline();
      hydratedToken.current = null;
      setUser(null);
      setSessionError(null);
      setIsLoading(Boolean(event.newValue));
      setToken(event.newValue);
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);
  const retrySession = () => { setIsLoading(true); setSessionAttempt((value) => value + 1); };

  const refreshUser = async (): Promise<UserProfile | null> => {
    if (!token) return null;
    const identityGeneration = evaluationIdentityGeneration();
    try {
      const data = await apiClient.get<{ user: UserProfile }>("/api/auth/me");
      if (localStorage.getItem("advisio_token") !== token || !evaluationIdentityIsCurrent(identityGeneration, token)) return null;
      verifiedOnline(data.user);
      setSessionError(null);
      setUser(data.user);
      return data.user;
    } catch (error) {
      if (localStorage.getItem("advisio_token") !== token || !evaluationIdentityIsCurrent(identityGeneration, token)) return null;
      if (error instanceof ApiError && [401, 403].includes(error.statusCode)) {
        forgetOffline();
        localStorage.removeItem("advisio_token");
        for (const key of ["advisio_theme:active", "advisio_color-theme:active", "advisio_college-theme:active"]) {
          localStorage.removeItem(key);
        }
        setToken(null);
        setUser(null);
        hydratedToken.current = null;
        if (token === '__evaluation__' && !window.location.pathname.startsWith('/evaluate')) window.location.assign('/evaluate');
      }
      return null;
    }
  };

  useEffect(() => {
    const handleFocus = () => {
      if (token && document.visibilityState === "visible") {
        void refreshUser();
      }
    };
    window.addEventListener("focus", handleFocus);
    window.addEventListener("online", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    const interval = window.setInterval(() => {
      if (!isOfflineSession && !isSwitchingCollege && navigator.onLine !== false) handleFocus();
    }, 60_000);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("online", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [token, isOfflineSession, isSwitchingCollege]);

  useEffect(() => {
    let cancelled = false;
    async function loadUser() {
      if (!token) { setIsLoading(false); return; }
      if (hydratedToken.current === token) { setIsLoading(false); return; }
      setIsLoading(true); setSessionError(null);
      const identityGeneration = evaluationIdentityGeneration();
      try {
        const data = await apiClient.get<{ user: UserProfile }>("/api/auth/me");
        if (cancelled || !evaluationIdentityIsCurrent(identityGeneration, token)) return;
        verifiedOnline(data.user);
        hydratedToken.current = token; setUser(data.user);
      } catch (error) {
        if (cancelled || !evaluationIdentityIsCurrent(identityGeneration, token)) return;
        if (error instanceof ApiError && [401, 403].includes(error.statusCode)) {
          forgetOffline();
          localStorage.removeItem("advisio_token");
          for (const key of ["advisio_theme:active", "advisio_color-theme:active", "advisio_college-theme:active"]) localStorage.removeItem(key);
          setToken(null); setUser(null); hydratedToken.current = null;
          if (token === '__evaluation__' && !window.location.pathname.startsWith('/evaluate')) window.location.assign('/evaluate');
        } else {
          const cached = !(error instanceof ApiError) && (error instanceof TypeError || navigator.onLine === false)
            ? await loadOfflineSession(token).catch(() => null) : null;
          if (cancelled || localStorage.getItem("advisio_token") !== token || !evaluationIdentityIsCurrent(identityGeneration, token)) return;
          if (cached) {
            setOfflineOnly(true); setOfflineExpiresAt(cached.expiresAt); setUser(cached.user);
          } else { setSessionError("We could not restore your session. Check your connection and try again."); }
        }
      } finally { if (!cancelled) setIsLoading(false); }
    }
    loadUser();
    return () => { cancelled = true; };
  }, [token, sessionAttempt]);

  async function hydrateSession(sessionToken: string): Promise<UserProfile | null> {
    await clearOfflineStorage().catch(() => {});
    verifiedOnline();
    setSessionError(null);
    localStorage.setItem("advisio_token", sessionToken);
    let resolvedUser: UserProfile | null = null;
    try {
      const profile = await apiClient.get<{ user: UserProfile }>("/api/auth/me", { headers: { Authorization: `Bearer ${sessionToken}` } });
      if (localStorage.getItem("advisio_token") !== sessionToken) return null;
      hydratedToken.current = sessionToken;
      resolvedUser = profile.user;
      setUser(profile.user);
      setSessionError(null);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 401) {
        localStorage.removeItem("advisio_token"); setUser(null); setToken(null); throw error;
      }
    }
    if (localStorage.getItem("advisio_token") === sessionToken) {
      if (hydratedToken.current !== sessionToken) { setUser(null); setIsLoading(true); }
      setToken(sessionToken);
    }
    return resolvedUser;
  }

  const login = async (email: string, password?: string) => {
    try {
      const data = await apiClient.post<{
        message: string;
        token: string;
        user: { id: string; universityId: string; email: string; firstName: string; lastName: string; roles: string[] };
      }>("/api/auth/login", { email, password });

      const hydrated = await hydrateSession(data.token);

      const primaryRole = (data.user.roles[0] || "RESEARCHER").toLowerCase();
      return { success: true, user: hydrated || undefined, role: primaryRole };
    } catch (error: any) {
      return { success: false, error: error.message || "Failed to sign in" };
    }
  };

  const loginWithGoogle = async (credential: string) => {
    try {
      const data = await apiClient.post<{
        message: string;
        token?: string;
        needsAcademicSetup?: boolean;
        onboardingToken?: string;
        onboardingStage?: GoogleOnboardingSession["onboardingStage"];
        facultyProfile?: GoogleOnboardingSession["facultyProfile"];
        user: { id: string; universityId: string; email: string; firstName: string; lastName: string; roles: string[] };
      }>("/api/auth/google", { credential });

      if (data.needsAcademicSetup && data.onboardingToken && data.onboardingStage) {
        localStorage.removeItem("advisio_token");
        setToken(null); setUser(null); hydratedToken.current = null; setSessionError(null);
        storeGoogleOnboardingSession({ ...data, onboardingToken: data.onboardingToken, onboardingStage: data.onboardingStage });
        return { success: true, needsAcademicSetup: true };
      }
      if (!data.token) return { success: false, error: "Google sign-in did not return a valid session. Please try again." };
      clearGoogleOnboardingSession();
      const hydrated = await hydrateSession(data.token);

      return {
        success: true,
        user: hydrated || undefined,
        role: (data.user.roles[0] || "RESEARCHER").toLowerCase(),
        needsAcademicSetup: data.needsAcademicSetup === true,
      };
    } catch (error: any) {
      return { success: false, error: error.message || "Google sign-in failed" };
    }
  };

  const register = async (payload: any) => {
    try {
      const data = await apiClient.post<{
        message: string;
        token?: string;
        status?: string;
        user: any;
        onboardingToken?: string | null;
      }>("/api/auth/register", payload);

      if (data.token) await hydrateSession(data.token);

      return {
        success: true,
        isPending: data.status === "PENDING" || !data.token,
        message: data.message,
        user: data.user,
        onboardingToken: data.onboardingToken,
      };
    } catch (error: any) {
      return { success: false, error: error.message || "Failed to register" };
    }
  };

  const [showLogoutModal, setShowLogoutModal] = useState(false);

  const [loggingOut, setLoggingOut] = useState(false);
  const confirmLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try { await apiClient.post("/api/auth/logout", undefined, { signal: AbortSignal.timeout(3000) }); }
    catch {
      // A failed audit acknowledgment must never trap a user in a local session.
      console.warn("Server sign-out acknowledgment unavailable; clearing local credentials.");
    }
    setShowLogoutModal(false);
    await clearOfflineStorage().catch(() => {});
    verifiedOnline();
    if (typeof window !== "undefined") {
      if (user?.id) {
        try {
          sessionStorage.removeItem(`advisio_dashboard_onboarding_completed_${user.id}`);
        } catch {}
      }
      localStorage.removeItem("advisio_token");
      localStorage.removeItem("advisio_theme:active");
      localStorage.removeItem("advisio_color-theme:active");
      localStorage.removeItem("advisio_college-theme:active");
      setToken(null);
      setUser(null);
      window.location.href = token === '__evaluation__' ? '/evaluate' : '/login';
    }
  };

  const switchCollege = async (collegeId: string): Promise<UserProfile> => {
    if (isSwitchingCollege) throw new Error("A college switch is already in progress.");
    setIsSwitchingCollege(true);
    try {
      const result = await apiClient.post<{ token: string }>("/api/auth/active-college", { collegeId });
      const profile = await apiClient.get<{ user: UserProfile }>("/api/auth/me", { headers: { Authorization: `Bearer ${result.token}` } });
      if (localStorage.getItem("advisio_token") !== token) throw new Error("Your session changed. Please try again.");
      if (profile.user.college?.id !== collegeId) throw new Error("College access could not be verified.");
      await clearOfflineStorage().catch(() => {});
      verifiedOnline();
      localStorage.setItem("advisio_token", result.token);
      hydratedToken.current = result.token;
      setUser(profile.user); setToken(result.token); setSessionError(null);
      return profile.user;
    } finally { setIsSwitchingCollege(false); }
  };
  const logout = () => {
    setShowLogoutModal(true);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        isAuthenticated: !!user,
        sessionError,
        retrySession,
        refreshUser,
        login,
        loginWithGoogle,
        register,
        logout,
        isSwitchingCollege,
        isOfflineSession,
        switchCollege,
      }}
    >
      {children}
      {showLogoutModal && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowLogoutModal(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-modal-title"
        >
          <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 flex flex-col gap-4">
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-red-50 text-red-600 border border-red-100">
                <i className="ti ti-logout text-2xl" />
              </div>
              <div className="flex-1">
                <h3 id="logout-modal-title" className="text-lg font-bold text-slate-900">
                  Are you sure you want to log out?
                </h3>
                <p className="mt-1 text-base text-slate-500 leading-relaxed">
                  You will be signed out of your session and returned to the login screen.
                  {user?.roles.some((role) => ["RESEARCHER", "STUDENT"].includes(role)) && " Saved offline files and drafts will be removed from this browser. Export any drafts you want to keep before signing out."}
                </p>
              </div>
            </div>

            <div className="mt-2 flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowLogoutModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmLogout}
                disabled={loggingOut}
                className="flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-red-700 active:scale-[0.98] transition-all cursor-pointer"
              >
                <i className="ti ti-logout text-base" />
                <span>Log Out</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    return {
      user: null,
      token: typeof window !== "undefined" ? localStorage.getItem("advisio_token") : null,
      isLoading: false,
      isAuthenticated: false,
      sessionError: null,
      retrySession: () => {},
      refreshUser: async () => null,
      login: async () => ({ success: false, role: undefined, error: "AuthProvider not mounted" }),
      loginWithGoogle: async () => ({ success: false, needsAcademicSetup: false, error: "AuthProvider not mounted" }),
      register: async () => ({ success: false, error: "AuthProvider not mounted" }),
      isSwitchingCollege: false,
      switchCollege: async () => { throw new Error("AuthProvider not mounted"); },
      logout: () => {
        if (typeof window !== "undefined") {
          localStorage.removeItem("advisio_token");
          localStorage.removeItem("advisio_theme:active");
          localStorage.removeItem("advisio_color-theme:active");
          localStorage.removeItem("advisio_college-theme:active");
          window.location.href = "/login";
        }
      },
    };
  }
  return context;
}
