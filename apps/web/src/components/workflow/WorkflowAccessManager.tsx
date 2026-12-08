import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { apiClient } from "@/lib/api-client";
import { WorkflowAcademics } from "./WorkflowAcademics";
import { academicButton, academicInput } from "./AcademicFields";
import type { AcademicDetails } from "@research-management/validations";
import "./workflow-access.css";
import { Modal } from "@/components/ui/Modal";
const button =
  "min-h-11 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 text-base font-semibold text-[var(--color-text-primary)] disabled:opacity-50";
export function WorkflowAccessManager({
  workflowId,
  workflowName,
  children,
}: {
  workflowId?: string;
  workflowName?: string;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const [params] = useSearchParams();
  const requestId = params.get("accessRequestId");
  const highlightedRequest = useRef<HTMLElement>(null);
  const [tab, setTab] = useState(requestId ? "Join requests" : "Members");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Record<string, any>>({});
  const [results, setResults] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<any>(null);
  const [correction, setCorrection] = useState("");
  const [selectedRequests, setSelectedRequests] = useState<string[]>([]);
  useEffect(() => {
    setTab(requestId ? "Join requests" : "Members");
    setSelected({});
    setResults([]);
    setError("");
    setNotice("");
    setSearch("");
    setReview(null);
    setSelectedRequests([]);
  }, [workflowId, requestId]);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const access = useQuery({
    queryKey: ["workflow-access", workflowId],
    queryFn: () =>
      apiClient.get<{ entries: any[]; academicDefaults?: AcademicDetails }>(
        `/api/workflows/${workflowId}/access`,
      ),
    enabled: Boolean(workflowId),
    refetchInterval: 15000,
    retry: false,
  });
  const hasLinkedRequest = access.data?.entries.some(
    (entry) => entry.id === requestId && entry.status === "PENDING",
  );
  useEffect(() => {
    if (tab === "Join requests" && hasLinkedRequest)
      highlightedRequest.current?.focus();
  }, [tab, hasLinkedRequest, requestId]);
  const contacts = useQuery({
    queryKey: ["workflow-access-contacts", workflowId, query],
    queryFn: () =>
      apiClient.get<{ contacts: any[] }>(
        `/api/workflows/${workflowId}/access/contacts`,
        { params: { q: query } },
      ),
    enabled: Boolean(workflowId && tab === "Invitations" && !access.isError),
  });
  const refresh = async () => {
    await client.invalidateQueries({
      predicate: (q) =>
        /workflow|enrollment|mail/.test(JSON.stringify(q.queryKey)),
    });
    window.dispatchEvent(new Event("notifications-updated"));
  };
  async function action(entry: any, value: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiClient.post(
        `/api/workflows/access/${entry.id}/${value === "resend" ? "resend" : "decision"}`,
        {
          action: value,
        },
      );
      setNotice(
        value === "resend"
          ? "Invitation reminder sent."
          : value === "approve"
            ? `${entry.user.firstName} has joined the workflow.`
            : "Workflow access updated.",
      );
      await refresh();
      setSelectedRequests((ids) => ids.filter((id) => id !== entry.id));
      setReview(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function approveSelected() {
    setBusy(true);
    setError("");
    setNotice("");
    let approved = 0;
    const failed: string[] = [];
    for (const id of selectedRequests) {
      try {
        await apiClient.post(`/api/workflows/access/${id}/decision`, {
          action: "approve",
        });
        approved++;
      } catch {
        failed.push(id);
      }
    }
    setSelectedRequests(failed);
    setNotice(
      `${approved} ${approved === 1 ? "student approved" : "students approved"}.`,
    );
    if (failed.length)
      setError(
        `${failed.length} requests could not be approved. They remain selected so you can review or retry them.`,
      );
    await refresh();
    setBusy(false);
  }
  async function send(ids: string[]) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const names = {
        ...selected,
        ...Object.fromEntries(
          (contacts.data?.contacts || []).map((c) => [c.id, c]),
        ),
        ...Object.fromEntries(
          (access.data?.entries || []).map((e) => [e.userId, e.user]),
        ),
      };
      const response = await apiClient.post<{ results: any[] }>(
        `/api/workflows/${workflowId}/access/invitations`,
        { userIds: ids },
      );
      setResults(
        response.results.map((r) => ({
          ...r,
          email: names[r.userId]?.email || r.userId,
        })),
      );
      setSelected((v) =>
        Object.fromEntries(
          Object.entries(v).filter(([id]) =>
            response.results.some(
              (r) => r.userId === id && r.status === "Failed",
            ),
          ),
        ),
      );
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function disable() {
    if (
      !window.confirm(
        "Disable this workflow's code and shared link? Existing requests remain reviewable.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await apiClient.delete(`/api/workflows/${workflowId}/invitation`);
      setNotice("Code and shared link disabled.");
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (!workflowId) return <>{children}</>;
  const entries = access.data?.entries || [];
  const pending = entries.filter(
    (e) => e.kind === "REQUEST" && e.status === "PENDING",
  );
  const shown =
    tab === "Join requests"
      ? pending
      : entries.filter((e) => e.kind === "INVITATION");
  return (
    <div className="workflow-access space-y-4">
      <div
        className="flex flex-wrap gap-2"
        role="tablist"
        aria-label="Workflow access"
      >
        {["Members", "Join requests", "Invitations", "Workflow settings"].map(
          (t) => (
            <button
              type="button"
              key={t}
              role="tab"
              aria-selected={t === tab}
              onClick={() => setTab(t)}
              className={`${button} ${t === tab ? "!bg-[var(--color-primary)] !text-white" : ""}`}
            >
              {t}
              {t === "Join requests" && pending.length
                ? ` (${pending.length})`
                : ""}
            </button>
          ),
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {notice}
        </p>
      )}
      {access.isError && (
        <p
          role="alert"
          className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"
        >
          {(access.error as Error).message}
        </p>
      )}
      {tab === "Workflow settings" ? (
        <WorkflowAcademics key={workflowId} workflowId={workflowId} />
      ) : tab === "Members" ? (
        <>
          {children}
          {!access.isError && (
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={() => void disable()}
            >
              Disable code and shared link
            </button>
          )}
        </>
      ) : (
        <section className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
          <h3 className="font-bold">
            {tab} for {workflowName}
          </h3>
          {tab === "Join requests" && (
            <p className="text-base text-[var(--color-text-secondary)]">
              Review the student's saved details, then choose Approve. There is
              no academic form to fill out for each student.
            </p>
          )}
          {access.data?.academicDefaults && (
            <p className="text-sm text-[var(--color-text-secondary)]">
              {access.data.academicDefaults.researchCourse} ·{" "}
              {access.data.academicDefaults.academicTerm} ·{" "}
              {access.data.academicDefaults.academicYear}
            </p>
          )}
          {tab === "Join requests" &&
            !access.isError &&
            !access.isPending &&
            pending.length > 1 && (
              <div className="wa-bulk">
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={
                      pending.filter((e) => !e.correctionRequest).length > 0 &&
                      pending
                        .filter((e) => !e.correctionRequest)
                        .every((e) => selectedRequests.includes(e.id))
                    }
                    onChange={(e) =>
                      setSelectedRequests(
                        e.target.checked
                          ? pending
                              .filter((e) => !e.correctionRequest)
                              .map((e) => e.id)
                          : [],
                      )
                    }
                  />
                  Select requests ready for approval
                </label>
                <button
                  className={academicButton}
                  disabled={busy || !selectedRequests.length}
                  onClick={() => void approveSelected()}
                >
                  {busy
                    ? "Approving…"
                    : `Approve selected (${selectedRequests.length})`}
                </button>
              </div>
            )}
          {tab === "Invitations" && !access.isError && (
            <div className="space-y-3 rounded-xl bg-[var(--color-surface-muted)] p-4">
              <p className="text-sm">
                Select up to 50 registered researchers. Invitations arrive in
                their Advisio inbox. Inviting a removed researcher explicitly
                authorizes restoring their access when they accept.
              </p>
              <input
                aria-label="Search researchers by name or email"
                placeholder="Search name or email"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-sm"
              />
              <div className="flex flex-wrap gap-2">
                {Object.values(selected).map((c: any) => (
                  <button
                    type="button"
                    key={c.id}
                    className={button}
                    onClick={() =>
                      setSelected((v) => {
                        const next = { ...v };
                        delete next[c.id];
                        return next;
                      })
                    }
                  >
                    {c.firstName} {c.lastName} ×
                  </button>
                ))}
              </div>
              <div className="max-h-52 space-y-1 overflow-auto">
                {contacts.isPending ? (
                  <p>Loading researchers...</p>
                ) : contacts.isError ? (
                  <p role="alert">Researchers could not be loaded.</p>
                ) : !contacts.data?.contacts.length ? (
                  <p>No eligible researchers found.</p>
                ) : (
                  contacts.data.contacts.map((c) => (
                    <label
                      key={c.id}
                      className="flex items-center gap-3 rounded-lg bg-[var(--color-surface)] p-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(selected[c.id])}
                        disabled={
                          busy ||
                          (!selected[c.id] &&
                            Object.keys(selected).length >= 50)
                        }
                        onChange={(e) =>
                          setSelected((v) => {
                            const next = { ...v };
                            if (e.target.checked) next[c.id] = c;
                            else delete next[c.id];
                            return next;
                          })
                        }
                      />
                      <span>
                        {c.firstName} {c.lastName}
                        <span className="block text-xs text-[var(--color-text-secondary)]">
                          {c.email}
                        </span>
                      </span>
                    </label>
                  ))
                )}
              </div>
              <button
                type="button"
                className={button}
                disabled={busy || !Object.keys(selected).length}
                onClick={() => void send(Object.keys(selected))}
              >
                {busy
                  ? "Sending..."
                  : `Send invitations (${Object.keys(selected).length})`}
              </button>
              {results.map((r) => (
                <p role="status" key={r.userId} className="text-xs">
                  {r.email}: {r.status}
                  {r.error ? ` - ${r.error}` : ""}
                </p>
              ))}
            </div>
          )}
          {access.isPending ? (
            <p>Loading...</p>
          ) : !shown.length ? (
            <p className="text-sm text-[var(--color-text-secondary)]">
              {tab === "Join requests"
                ? "No pending join requests."
                : "No invitations sent yet."}
            </p>
          ) : (
            shown.map((e) => (
              <article
                key={e.id}
                ref={e.id === requestId ? highlightedRequest : undefined}
                tabIndex={e.id === requestId ? -1 : undefined}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] p-3 ${e.id === requestId ? "ring-2 ring-[var(--color-primary)]" : ""}`}
              >
                <div className="wa-student">
                  {e.kind === "REQUEST" && (
                    <input
                      aria-label={`Select ${e.user.firstName} ${e.user.lastName}`}
                      type="checkbox"
                      disabled={busy || Boolean(e.correctionRequest)}
                      checked={selectedRequests.includes(e.id)}
                      onChange={(event) =>
                        setSelectedRequests((ids) =>
                          event.target.checked
                            ? [...ids, e.id]
                            : ids.filter((id) => id !== e.id),
                        )
                      }
                    />
                  )}
                  <div>
                    <strong className="text-base">
                      {e.user.firstName} {e.user.lastName}
                    </strong>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                      {e.user.email} · {e.user.universityId} ·{" "}
                      {e.user.program?.name}
                    </p>
                    <p className="wa-student-academics">
                      {[
                        e.user.academicSelfReport?.yearLevel ||
                          e.user.researcherProfile?.yearLevel ||
                          e.user.researcherProfile?.academicStage,
                        e.user.academicSelfReport?.section,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Academic profile not added yet"}
                    </p>
                    <p className="wa-project">
                      <span>Project:</span>{" "}
                      {e.user.memberships?.[0]?.research?.title ||
                        e.user.researcherProfile?.tentativeTitle ||
                        "No project yet — can be added later"}
                    </p>
                    {e.correctionRequest && (
                      <p className="wa-correction">
                        Update requested: {e.correctionRequest}
                      </p>
                    )}
                    <p className="text-xs">
                      {new Date(e.createdAt).toLocaleString()} ·{" "}
                      {e.status.toLowerCase()}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {e.kind === "REQUEST" ? (
                    <>
                      <button
                        className={academicButton}
                        disabled={busy}
                        onClick={() => void action(e, "approve")}
                      >
                        Approve
                      </button>
                      <button
                        className={button}
                        disabled={busy}
                        onClick={() => {
                          setReview(e);
                          setCorrection("");
                          setError("");
                        }}
                      >
                        View details
                      </button>
                      <button
                        className={button}
                        disabled={busy}
                        onClick={() => void action(e, "decline")}
                      >
                        Decline
                      </button>
                    </>
                  ) : e.status === "PENDING" ? (
                    <>
                      <button
                        className={button}
                        disabled={busy}
                        onClick={() => void action(e, "resend")}
                      >
                        Resend
                      </button>
                      <button
                        className={button}
                        disabled={busy}
                        onClick={() => void action(e, "revoke")}
                      >
                        Revoke
                      </button>
                    </>
                  ) : (
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() => void send([e.userId])}
                    >
                      Send new invitation
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
        </section>
      )}
      {review && (
        <Modal
          isOpen
          title={`${review.user.firstName} ${review.user.lastName}`}
          onClose={() => {
            if (!busy) setReview(null);
          }}
          maxWidth="xl"
        >
          <div className="space-y-5">
            <p className="text-base text-[var(--color-text-secondary)]">
              Check these saved details. The student can update their profile if
              a correction is needed.
            </p>
            <dl className="wa-review">
              <div>
                <dt>Email</dt>
                <dd>{review.user.email}</dd>
              </div>
              <div>
                <dt>Student ID</dt>
                <dd>{review.user.universityId}</dd>
              </div>
              <div>
                <dt>Year level</dt>
                <dd>
                  {review.user.academicSelfReport?.yearLevel ||
                    review.user.researcherProfile?.yearLevel ||
                    review.user.researcherProfile?.academicStage ||
                    "Not added yet"}
                </dd>
              </div>
              <div>
                <dt>Section</dt>
                <dd>
                  {review.user.academicSelfReport?.section ||
                    "Not added (optional)"}
                </dd>
              </div>
              <div>
                <dt>Project</dt>
                <dd>
                  {review.user.memberships?.[0]?.research?.title ||
                    review.user.researcherProfile?.tentativeTitle ||
                    "Can be added later"}
                </dd>
              </div>
            </dl>
            <form
              className="space-y-3 border-t border-[var(--color-border)] pt-4"
              onSubmit={async (event) => {
                event.preventDefault();
                setBusy(true);
                setError("");
                try {
                  await apiClient.post(
                    "/api/workflows/access/" + review.id + "/correction",
                    { message: correction },
                  );
                  setNotice(
                    "Correction requested. The student will be notified.",
                  );
                  await refresh();
                  setReview(null);
                } catch (e: any) {
                  setError(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label className="block text-base font-semibold">
                Need the student to change something?
                <textarea
                  className={academicInput}
                  required
                  maxLength={1000}
                  rows={3}
                  value={correction}
                  onChange={(e) => setCorrection(e.target.value)}
                  placeholder="For example: Please add your current year level in your profile."
                />
              </label>
              <button className={button} disabled={busy || !correction.trim()}>
                Request correction
              </button>
            </form>
            {error && (
              <p role="alert" className="text-base text-rose-700">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                className={academicButton}
                disabled={busy}
                onClick={() => void action(review, "approve")}
              >
                {busy ? "Please wait…" : "Approve student"}
              </button>
              <button
                className={button}
                disabled={busy}
                onClick={() => setReview(null)}
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
