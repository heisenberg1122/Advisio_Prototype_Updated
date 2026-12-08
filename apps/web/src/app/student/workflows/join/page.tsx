import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { useSavedProject } from "@/components/workflow/SavedProjectSetup";
export default function JoinWorkflowPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { user } = useAuth();
  const saved = useSavedProject(user?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["workflow-invitation", code],
    queryFn: () =>
      apiClient.get<{ invitation: any }>(
        `/api/workflows/invitation/${encodeURIComponent(code)}`,
      ),
    retry: false,
  });
  const invitation = query.data?.invitation;
  async function request() {
    setBusy(true);
    setError("");
    try {
      const result = await apiClient.post<{ alreadyJoined?: boolean }>(
        `/api/workflows/join/${encodeURIComponent(code)}`,
        {},
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["workflow-access-me"] }),
        client.invalidateQueries({ queryKey: ["workflow-invitation", code] }),
      ]);
      if (result.alreadyJoined) navigate("/student/tasks", { replace: true });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto w-full max-w-2xl p-5">
      <section className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
        {query.isPending ? (
          <p role="status">Checking workflow link...</p>
        ) : query.isError || !invitation ? (
          <>
            <h1 data-guide="class-invitation" className="text-xl font-bold">Workflow link unavailable</h1>
            <p>
              {(query.error as Error)?.message ||
                "This link is invalid, expired, or unavailable to your account."}
            </p>
            <button onClick={() => navigate("/student/tasks")}>
              Go to Tasks & Requirements
            </button>
          </>
        ) : (
          <>
            <h1 data-guide="class-invitation" className="text-2xl font-bold">
              Join a class · {invitation.name}
            </h1>
            <p>
              Professor: {invitation.professor.firstName}{" "}
              {invitation.professor.lastName}
            </p>
            {invitation.academicDefaults && <p className="text-base text-[var(--color-text-secondary)]">{[invitation.academicDefaults.researchCourse, invitation.academicDefaults.academicTerm, invitation.academicDefaults.academicYear].filter(Boolean).join(" · ")}</p>}
            <div className="space-y-2 rounded-xl bg-[var(--color-surface-muted)] p-4 text-base"><p className="font-semibold">Your saved information will be used</p><p>{saved.data?.profile?.tentativeTitle ? `Project: ${saved.data.profile.tentativeTitle}` : "No project yet? You can join now and add one later."}</p><p className="text-[var(--color-text-secondary)]">The course and semester come from this workflow. You don’t need to enter them again.</p><button className="min-h-11 font-semibold text-[var(--color-primary)]" onClick={() => navigate("/student/settings")}>Review my profile</button></div>
            <p className="text-sm text-[var(--color-text-secondary)]">
              Milestones, tasks, resources, and participants become available
              after your request is approved.
            </p>
            {error && (
              <p role="alert" className="text-rose-600">
                {error}
              </p>
            )}
            {invitation.alreadyJoined ? (
              <button
                onClick={() => navigate("/student/tasks")}
                className="rounded-lg bg-[#173f63] px-4 py-2 font-bold text-white"
              >
                View Tasks & Requirements
              </button>
            ) : invitation.requestStatus === "PENDING" ? (
              <div className="space-y-2">
                <p role="status">Request sent. Waiting for {invitation.professor.firstName} {invitation.professor.lastName} to approve it.</p>
                <button type="button" onClick={() => navigate("/student/tasks")}>Back to Tasks & Requirements</button>
              </div>
            ) : invitation.requestStatus === "DECLINED" ? (
              <p>
                Your request was declined. Contact the professor for an
                invitation.
              </p>
            ) : (
              <div className="flex gap-3">
                <button
                  onClick={() => navigate("/student/tasks")}
                  className="min-h-11 rounded-xl border px-4 py-3 text-base"
                >
                  Cancel
                </button>
                <button
                  disabled={busy}
                  onClick={() => void request()}
                  className="min-h-11 rounded-xl bg-[#173f63] px-5 py-3 text-base font-bold text-white disabled:opacity-50"
                >
                  {busy ? "Sending request..." : "Request to join"}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </main>
  );
}
