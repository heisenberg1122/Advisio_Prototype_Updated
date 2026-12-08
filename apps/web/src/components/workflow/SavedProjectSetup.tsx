import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { academicButton, academicInput } from "./AcademicFields";

type SavedProject = {
  projectConnectedAt?: string | null;
  tentativeTitle: string | null;
  researchStatus: string | null;
  researchType: string | null;
  groupSetup: string | null;
  invitationCode: string | null;
};
export function useSavedProject(userId?: string) {
  return useQuery({
    queryKey: ["saved-onboarding-project", userId],
    queryFn: () =>
      apiClient.get<{ profile: SavedProject | null }>(
        "/api/research/onboarding",
      ),
    enabled: Boolean(userId),
  });
}

export function SavedProjectSetup({
  profile,
  enrollments,
  onConnected,
}: {
  profile: SavedProject;
  enrollments: Array<{ workflowId: string; workflow: { name: string } }>;
  onConnected?: () => void;
}) {
  const client = useQueryClient();
  const access = useQuery({
    queryKey: ["workflow-access-me"],
    queryFn: () =>
      apiClient.get<{
        entries: Array<{
          kind: string;
          status: string;
          workflow: { name: string };
        }>;
      }>("/api/workflows/access/me"),
    refetchInterval: 15000,
  });
  const pending = access.data?.entries.find(
    (entry) => entry.kind === "REQUEST" && entry.status === "PENDING",
  );
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(profile.tentativeTitle || "");
  const [arrangement, setArrangement] = useState(
    profile.researchType || "INDIVIDUAL",
  );
  const [workflowId, setWorkflowId] = useState(
    enrollments.length === 1 ? enrollments[0].workflowId : "",
  );
  const selectedWorkflow =
    workflowId || (enrollments.length === 1 ? enrollments[0].workflowId : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const joiningGroup = profile.groupSetup === "JOIN_GROUP";
  return (
    <section
      className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6"
      aria-labelledby="saved-project-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-[var(--color-text-secondary)]">
            Saved during registration
          </p>
          <h2 id="saved-project-title" className="mt-1 text-xl font-bold">
            Your project details are saved
          </h2>
        </div>
        {!editing && (
          <button
            className="min-h-11 px-2 font-semibold text-[var(--color-primary)]"
            onClick={() => setEditing(true)}
          >
            Edit project details
          </button>
        )}
      </div>
      {editing ? (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await apiClient.patch("/api/research/onboarding", {
                tentativeTitle: title,
                researchType: arrangement,
              });
              await client.invalidateQueries({
                queryKey: ["saved-onboarding-project"],
              });
              setEditing(false);
            } catch (e: any) {
              setError(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="block text-base font-semibold">
            Project title
            <input
              className={academicInput}
              required
              minLength={3}
              maxLength={300}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
            />
          </label>
          <label className="block text-base font-semibold">
            Research arrangement
            <select
              className={academicInput}
              value={arrangement}
              onChange={(e) => setArrangement(e.target.value)}
              disabled={busy}
            >
              <option value="INDIVIDUAL">Individual</option>
              <option value="GROUP">Group</option>
            </select>
          </label>
          <div className="flex gap-3">
            <button className={academicButton} disabled={busy}>
              {busy ? "Saving…" : "Save changes"}
            </button>
            <button
              type="button"
              disabled={busy}
              className="min-h-11 px-4"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-lg font-semibold">
            {profile.tentativeTitle ||
              "Add your project title when you’re ready"}
          </p>
          <p className="text-base text-[var(--color-text-secondary)]">
            {profile.researchType === "GROUP"
              ? "Group project"
              : profile.researchType === "INDIVIDUAL"
                ? "Individual project"
                : "Research arrangement can be chosen later"}
          </p>
        </>
      )}
      <p className="text-base leading-7 text-[var(--color-text-secondary)]">
        {joiningGroup
          ? "Use your saved invitation to join your existing group. Your group’s approval rules still apply."
          : enrollments.length
            ? "Continue with these saved details in your approved workflow. You don’t need to enter your project again."
            : pending
              ? `Your request to join ${pending.workflow.name} is waiting for your professor’s approval. Your saved project will be connected after approval. You don’t need to submit another request.`
              : "Join your professor’s workflow. After approval, Advisio will connect these details to your project automatically. Your professor will still review your title if the workflow requires it."}
      </p>
      {!editing &&
        (joiningGroup ? (
          <Link
            className={academicButton + " inline-flex items-center"}
            to={`/student/join-group?code=${encodeURIComponent(profile.invitationCode || "")}`}
          >
            Join existing group
          </Link>
        ) : enrollments.length ? (
          <div className="space-y-3">
            {enrollments.length > 1 && (
              <label className="block text-base">
                Choose your approved workflow
                <select
                  className={academicInput}
                  value={selectedWorkflow}
                  onChange={(e) => setWorkflowId(e.target.value)}
                >
                  <option value="">Choose a workflow</option>
                  {enrollments.map((e) => (
                    <option key={e.workflowId} value={e.workflowId}>
                      {e.workflow.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className={academicButton}
              disabled={busy || !selectedWorkflow}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await apiClient.post("/api/research/onboarding/connect", {
                    workflowId: selectedWorkflow,
                  });
                  await Promise.all([
                    client.invalidateQueries({
                      queryKey: ["student-research"],
                    }),
                    client.invalidateQueries({
                      queryKey: ["student-workspaces"],
                    }),
                  ]);
                  onConnected?.();
                } catch (e: any) {
                  setError(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy
                ? "Connecting your project…"
                : "Continue with saved project"}
            </button>
          </div>
        ) : pending ? (
          <p
            role="status"
            className="rounded-xl bg-[var(--color-surface-muted)] p-4 text-base font-semibold"
          >
            Waiting for professor approval
          </p>
        ) : access.isPending ? (
          <p role="status" className="text-base">
            Checking your workflow request…
          </p>
        ) : (
          <Link
            className={academicButton + " inline-flex items-center"}
            to="/student/tasks"
          >
            Find or join a workflow
          </Link>
        ))}
      {error && (
        <p role="alert" className="text-base text-rose-700">
          {error}
        </p>
      )}
    </section>
  );
}
