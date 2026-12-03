"use client";

import React, { useEffect, useState, useMemo } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Award,
  BookOpen,
  BookOpenCheck,
  Check,
  GraduationCap,
  HelpCircle,
  Landmark,
  Loader2,
  LogOut,
  Radio,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
  ArrowRight,
} from "lucide-react";
import { useAuth } from "@/providers/auth-provider";
import { useDashboardWorkspace } from "@/providers/dashboard-workspace-provider";
import { getAcademicIdentity } from "@/lib/academic-identity";
import {
  type DashboardWorkspace,
  type DashboardWorkspaceId,
  isSafeInternalUrl,
  getSafeReturnWorkspace,
} from "@research-management/auth";

const WORKSPACE_ICONS: Record<DashboardWorkspaceId, React.ComponentType<{ className?: string }>> = {
  researcher: GraduationCap,
  adviser: Users,
  panelist: Award,
  coordinator: BookOpen,
  dean: Landmark,
  "system-admin": Settings,
};

export default function ChooseDashboardPage() {
  const { user, isAuthenticated, isLoading: isAuthLoading, logout } = useAuth();
  const identity = getAcademicIdentity({ college: user?.college, program: user?.program });
  const {
    availableWorkspaces,
    rememberedWorkspaceId,
    completeOnboarding,
    isSwitching,
    switchError,
    clearSwitchError,
  } = useDashboardWorkspace();

  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  // Validate internal return URL
  const returnUrlParam = searchParams.get("returnUrl");
  const stateFrom = (location.state as any)?.from;
  const rawReturnUrl =
    returnUrlParam ||
    (stateFrom
      ? `${stateFrom.pathname || ""}${stateFrom.search || ""}${stateFrom.hash || ""}`
      : null);
  const validatedReturnUrl = isSafeInternalUrl(rawReturnUrl)
    ? rawReturnUrl
    : null;

  // Preselection logic:
  // 1. Authorized return workspace
  // 2. Remembered workspace
  // 3. First in registry order
  const preselectedId = useMemo(() => {
    if (validatedReturnUrl) {
      const match = getSafeReturnWorkspace(
        validatedReturnUrl,
        availableWorkspaces
      );
      if (match) return match.id;
    }
    if (
      rememberedWorkspaceId &&
      availableWorkspaces.some((w) => w.id === rememberedWorkspaceId)
    ) {
      return rememberedWorkspaceId;
    }
    return availableWorkspaces[0]?.id || "researcher";
  }, [validatedReturnUrl, rememberedWorkspaceId, availableWorkspaces]);

  const [selectedId, setSelectedId] = useState<string>(preselectedId);

  useEffect(() => {
    setSelectedId(preselectedId);
  }, [preselectedId]);

  // If single-role user navigates here, resolve directly to their destination
  useEffect(() => {
    if (isAuthLoading) return;
    if (!isAuthenticated || !user) {
      navigate("/login", { replace: true });
      return;
    }
    if (availableWorkspaces.length === 1) {
      void completeOnboarding(availableWorkspaces[0].id, validatedReturnUrl);
    }
  }, [
    isAuthLoading,
    isAuthenticated,
    user,
    availableWorkspaces,
    completeOnboarding,
    validatedReturnUrl,
    navigate,
  ]);

  if (isAuthLoading) {
    return (
      <main className="grid min-h-screen place-items-center bg-[var(--color-background)]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-[var(--color-primary)]" />
          <p className="text-sm font-semibold text-[var(--color-text-secondary)]">
            Loading your academic profile…
          </p>
        </div>
      </main>
    );
  }

  if (!isAuthenticated || !user) {
    return null;
  }

  // Access Help Screen when zero eligible roles are found
  if (availableWorkspaces.length === 0) {
    return (
      <main className="min-h-screen bg-[var(--color-background)] flex flex-col justify-center items-center p-4 sm:p-6 font-sans">
        <section className="w-full max-w-lg rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)] p-8 shadow-xl text-center space-y-6">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 border border-amber-100">
            <HelpCircle className="h-8 w-8" />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-extrabold text-[var(--color-text-primary)] tracking-tight">
              Access Help
            </h1>
            <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">
              No authorized research role or academic dashboard is currently
              assigned to your account.
            </p>
            <p className="text-xs text-[var(--color-text-muted)]">
              Account: {user.email} ({user.universityId})
            </p>
          </div>
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-xs text-[var(--color-text-secondary)] leading-relaxed text-left">
            <p className="font-semibold text-[var(--color-text-primary)] mb-1">
              What should you do?
            </p>
            <ul className="list-disc list-inside space-y-1">
              <li>
                Contact your Department Coordinator or Dean&apos;s Office to verify
                role assignment.
              </li>
              <li>
                Reach out to the Advisio System Administrator for account
                support.
              </li>
            </ul>
          </div>
          <button
            type="button"
            onClick={logout}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 py-3 text-sm font-bold text-[var(--college-on-primary)] dark:text-[var(--college-on-primary-dark)] hover:bg-[var(--color-primary-dark)] transition cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </section>
      </main>
    );
  }

  const selectedWorkspace =
    availableWorkspaces.find((w) => w.id === selectedId) ||
    availableWorkspaces[0];

  const handleContinue = async () => {
    if (!selectedWorkspace) return;
    clearSwitchError();
    await completeOnboarding(selectedWorkspace.id, validatedReturnUrl);
  };

  return (
    <main className="min-h-screen bg-[var(--color-background)] text-[var(--color-text-primary)] flex flex-col justify-center items-center py-12 px-4 sm:px-6 lg:px-8 font-sans">
      <div className="w-full max-w-2xl space-y-8 animate-fade-in-up">
        {/* Top Header Branding */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center">
              <img
                src="/advisio-logo.png"
                alt="Advisio"
                className="h-full w-full object-contain"
              />
            </div>
            <div>
              <div className="text-lg font-black tracking-tight text-[var(--color-text-primary)]">
                ADVISIO
              </div>
              <div className="text-xs font-extrabold uppercase tracking-widest text-[var(--color-primary)]">
                Research Portal
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-right">
            <div>
              <p className="text-xs font-bold text-[var(--color-text-primary)] leading-tight">
                {user.college?.name || "University of the Assumption"}
              </p>
              <p className="text-xs text-[var(--color-text-secondary)]">
                {user.firstName} {user.lastName}
              </p>
            </div>
            <img
              src={identity?.logoSrc || "/school-logo.png"}
              alt={identity?.logoAlt || "University of the Assumption logo"}
              className="h-9 w-9 object-contain"
            />
          </div>
        </header>

        {/* Title & Introduction */}
        <div className="bg-[var(--color-surface)] rounded-3xl border border-[var(--color-border)] shadow-xl p-6 sm:p-8 space-y-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-primary-light)] px-2.5 py-0.5 text-xs font-black uppercase tracking-wider text-[var(--color-primary)]">
              Multi-Role Account
            </span>
            <h1 className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--color-text-primary)]">
              Choose your dashboard
            </h1>
            <p className="mt-2 text-sm text-[var(--color-text-secondary)] leading-relaxed">
              Your account has multiple roles. Choose where you want to start.
              You can switch dashboards anytime from your profile menu.
            </p>
          </div>

          {switchError && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700 animate-shake"
            >
              <ShieldAlert className="h-5 w-5 shrink-0 text-rose-600 mt-0.5" />
              <div className="flex-1">
                <p>{switchError}</p>
                <p className="mt-1 font-normal text-rose-500">
                  Please select an active role or click retry.
                </p>
              </div>
            </div>
          )}

          {/* Accessible Role Cards */}
          <div
            role="radiogroup"
            aria-label="Assigned dashboards"
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-2"
          >
            {availableWorkspaces.map((ws) => {
              const isSelected = selectedId === ws.id;
              const IconComponent = WORKSPACE_ICONS[ws.id] || BookOpen;

              return (
                <div
                  key={ws.id}
                  role="radio"
                  tabIndex={0}
                  aria-checked={isSelected}
                  onClick={() => {
                    setSelectedId(ws.id);
                    clearSwitchError();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      setSelectedId(ws.id);
                      clearSwitchError();
                    }
                  }}
                  className={`relative flex flex-col justify-between p-5 rounded-2xl border-2 transition-all cursor-pointer text-left outline-none focus-visible:ring-4 focus-visible:ring-[var(--college-focus-ring)] select-none ${
                    isSelected
                      ? "border-[var(--color-primary)] bg-[var(--color-primary-light)] shadow-sm ring-1 ring-[var(--color-primary)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)]"
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div
                        className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                          isSelected
                            ? "bg-[var(--color-primary)] text-[var(--college-on-primary)] dark:text-[var(--college-on-primary-dark)]"
                            : "bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)]"
                        }`}
                      >
                        <IconComponent className="h-5 w-5" />
                      </div>
                      <div
                        className={`flex h-5 w-5 items-center justify-center rounded-full border transition-all ${
                          isSelected
                            ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--college-on-primary)] dark:text-[var(--college-on-primary-dark)]"
                            : "border-[var(--color-border)] bg-[var(--color-surface)]"
                        }`}
                      >
                        {isSelected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                      </div>
                    </div>

                    <div>
                      <h2 className="text-base font-bold text-[var(--color-text-primary)]">
                        {ws.label}
                      </h2>
                      <p className="mt-1 text-xs text-[var(--color-text-secondary)] leading-relaxed line-clamp-3">
                        {ws.description}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[var(--color-border)] flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--color-text-secondary)] uppercase tracking-wider text-[10px]">
                      {user.college?.code || "Institutional"}
                    </span>
                    {isSelected && (
                      <span className="font-bold text-[var(--color-primary)]">
                        Selected
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Primary & Sign Out Actions */}
          <div className="pt-4 border-t border-[var(--color-border)] flex flex-col-reverse sm:flex-row items-center justify-between gap-3">
            <button
              type="button"
              onClick={logout}
              className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)] transition cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign out</span>
            </button>

            <button
              type="button"
              disabled={isSwitching || !selectedWorkspace}
              onClick={handleContinue}
              className="w-full sm:w-auto flex items-center justify-center gap-2.5 rounded-xl bg-[var(--color-primary)] px-6 py-3.5 text-sm font-extrabold text-[var(--college-on-primary)] dark:text-[var(--college-on-primary-dark)] shadow-md hover:bg-[var(--color-primary-dark)] active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
            >
              {isSwitching ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Entering {selectedWorkspace?.label}…</span>
                </>
              ) : (
                <>
                  <span>Continue to {selectedWorkspace?.label}</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
