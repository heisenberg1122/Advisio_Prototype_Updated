import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { Modal } from "@/components/ui/Modal";
import {
  isSoloResearch,
  researchProjectLabel,
} from "@/lib/research-participation";

type Person = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
};
type Change = {
  id: string;
  kind: "STUDENT_CHANGE" | "ADVISER_WITHDRAWAL";
  status: string;
  reason: string;
  responseNote?: string;
  createdAt: string;
  adviser: Person;
  replacement?: Person;
  requestedBy: Person;
  research: {
    id: string;
    title: string;
    groupName?: string;
    participationMode?: "SOLO" | "GROUP";
    members?: { user: Person }[];
  };
};
function AffectedResearchers({ research }: { research: Change["research"] }) {
  const people = research.members?.map((member) => member.user) || [];
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">
        {isSoloResearch(research) ? "Individual researcher" : "Research group"}
      </p>
      {people.length ? (
        <ul aria-label="Affected researchers">
          {people.map((person) => (
            <li key={person.id}>
              {name(person)}{" "}
              <span className="text-[var(--color-text-secondary)]">
                · {person.email}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          Researcher information is unavailable. Open the project workspace to
          review its members.
        </p>
      )}
    </div>
  );
}
export function AdviserAssignmentNotice({
  change,
}: {
  change: Omit<Change, "research" | "requestedBy">;
}) {
  const pending = change.status === "PENDING";
  const ended = change.kind === "ADVISER_WITHDRAWAL";
  return (
    <section className={panel} aria-label="Adviser assignment update">
      <h4 className="font-semibold">
        {change.status === "APPROVED"
          ? "Replacement adviser assigned"
          : ended
            ? "Adviser ended assignment"
            : change.status === "REJECTED"
              ? "Adviser change declined"
              : change.status === "CANCELLED"
                ? "Adviser change cancelled"
                : "Adviser change requested"}
      </h4>
      <p className="text-sm">
        {ended ? "Previous adviser" : "Adviser"}: {name(change.adviser)} ·{" "}
        {new Date(change.createdAt).toLocaleString()}
      </p>
      <p className="whitespace-pre-wrap text-sm">{change.reason}</p>
      {pending && (
        <>
          <p className="font-semibold">Awaiting coordinator reassignment</p>
          <p className="text-sm">
            {ended
              ? "Your adviser has ended the assignment. Your coordinator will choose and approve a replacement. You do not need to submit another adviser request."
              : "Your current adviser stays assigned until the coordinator approves a replacement."}
          </p>
        </>
      )}
      {change.replacement && (
        <p className="text-sm">
          Replacement adviser: {name(change.replacement)}
        </p>
      )}
      {change.responseNote && (
        <p className="whitespace-pre-wrap text-sm">
          Coordinator: {change.responseNote}
        </p>
      )}
    </section>
  );
}
const name = (person?: Person) =>
  person ? `${person.firstName} ${person.lastName}` : "";
const button =
  "rounded-xl border border-[var(--color-border)] px-4 py-2 text-sm font-semibold disabled:opacity-50";
const field =
  "mt-2 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-[var(--color-text-primary)]";
const panel =
  "space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-[var(--color-text-primary)]";

async function refreshAssignments(client: ReturnType<typeof useQueryClient>) {
  // Project membership drives access, capacity, consultations, and milestone views.
  await client.invalidateQueries();
}

export function StudentAdviserChange({
  researchId,
  canRequest,
  hasAdviser,
}: {
  researchId: string;
  canRequest: boolean;
  hasAdviser: boolean;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const query = useQuery({
    queryKey: ["adviser-changes", researchId],
    queryFn: () =>
      apiClient.get<{ requests: Change[] }>(
        `/api/adviser-changes?researchId=${researchId}`,
      ),
  });
  const pending = query.data?.requests.find(
    (request) => request.status === "PENDING",
  );
  const latest = query.data?.requests[0];
  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      await apiClient.post("/api/adviser-changes", {
        researchId,
        reason: reason.trim(),
      });
      setOpen(false);
      setReason("");
      await refreshAssignments(client);
    } catch (error: any) {
      setError(error.message || "Unable to request an adviser change.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-4 space-y-3">
      {query.isError && (
        <p role="alert">
          Unable to load adviser change requests.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </p>
      )}
      {latest && <AdviserAssignmentNotice change={latest} />}
      {canRequest && hasAdviser && (
        <button
          type="button"
          className={button}
          disabled={Boolean(pending) || query.isPending || query.isError}
          onClick={() => {
            setError("");
            setOpen(true);
          }}
        >
          Request adviser change
        </button>
      )}
      {!canRequest && hasAdviser && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Your research leader can request an adviser change.
        </p>
      )}
      <Modal
        isOpen={open}
        onClose={() => {
          if (!saving) setOpen(false);
        }}
        title="Request adviser change"
        subtitle="Your coordinator will review the request. Your current adviser remains assigned until a replacement is approved."
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={button}
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={button}
              disabled={saving || reason.trim().length < 10}
              onClick={() => void submit()}
            >
              {saving ? "Sending…" : "Submit request"}
            </button>
          </div>
        }
      >
        <label className="block">
          Reason for the change
          <textarea
            className={field}
            rows={5}
            minLength={10}
            maxLength={2000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Explain why a change is needed (at least 10 characters)."
          />
        </label>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
          Your adviser and coordinator will be notified. Research records and
          consultation history will be preserved.
        </p>
        {error && (
          <p role="alert" className="mt-3 text-red-600">
            {error}
          </p>
        )}
      </Modal>
    </div>
  );
}

function ChangeReview({
  request,
  onClose,
}: {
  request: Change;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [decision, setDecision] = useState("approve");
  const [replacementId, setReplacementId] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const candidates = useQuery({
    queryKey: ["adviser-change-candidates", request.id],
    queryFn: () =>
      apiClient.get<{ candidates: Person[] }>(
        `/api/adviser-changes/${request.id}/candidates`,
      ),
  });
  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      await apiClient.patch(`/api/adviser-changes/${request.id}/review`, {
        decision,
        ...(decision === "approve" ? { replacementId } : {}),
        note: note.trim(),
      });
      onClose();
      await refreshAssignments(client);
    } catch (error: any) {
      setError(error.message || "Unable to review this request.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Review adviser reassignment"
      subtitle={researchProjectLabel(request.research)}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={button}
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className={button}
            disabled={
              saving ||
              note.trim().length < 10 ||
              (decision === "approve" &&
                (!replacementId || candidates.isError || candidates.isPending))
            }
            onClick={() => void submit()}
          >
            {saving
              ? "Saving…"
              : decision === "approve"
                ? "Approve replacement"
                : "Decline request"}
          </button>
        </div>
      }
    >
      <AffectedResearchers research={request.research} />
      <p className="mt-3 text-sm">
        {request.kind === "ADVISER_WITHDRAWAL"
          ? "Previous adviser"
          : "Current adviser"}
        : {name(request.adviser)}
      </p>
      <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
        {request.kind === "ADVISER_WITHDRAWAL"
          ? "Assignment ended"
          : "Change requested"}
        :{" "}
        {new Date(request.createdAt).toLocaleString("en-PH", {
          timeZone: "Asia/Manila",
        })}
      </p>
      <p className="mt-3 whitespace-pre-wrap">{request.reason}</p>
      {request.kind === "STUDENT_CHANGE" && (
        <label className="mt-4 block">
          Decision
          <select
            className={field}
            value={decision}
            onChange={(event) => setDecision(event.target.value)}
          >
            <option value="approve">Approve with replacement</option>
            <option value="reject">Decline and keep current adviser</option>
          </select>
        </label>
      )}
      {decision === "approve" && (
        <div className="mt-4">
          <label className="block">
            Replacement adviser
            <select
              className={field}
              value={replacementId}
              onChange={(event) => setReplacementId(event.target.value)}
              disabled={candidates.isPending || candidates.isError}
            >
              <option value="">
                {candidates.isPending
                  ? "Loading advisers…"
                  : "Select an available adviser"}
              </option>
              {candidates.data?.candidates.map((person) => (
                <option key={person.id} value={person.id}>
                  {name(person)} · {person.email}
                </option>
              ))}
            </select>
          </label>
          {candidates.isError && (
            <p role="alert" className="mt-2 text-red-600">
              Unable to load eligible advisers.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void candidates.refetch()}
              >
                Retry
              </button>
            </p>
          )}
          {candidates.data?.candidates.length === 0 && (
            <p className="mt-2 text-sm">
              No eligible adviser currently has capacity. Arrange availability,
              then retry.
            </p>
          )}
          <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
            Approval assigns the selected adviser and notifies the{" "}
            {isSoloResearch(request.research) ? "researcher" : "research group"}{" "}
            and advisers. Future consultations with the previous adviser are
            cancelled; past records remain.
          </p>
        </div>
      )}
      <label className="mt-4 block">
        Review note
        <textarea
          className={field}
          rows={4}
          minLength={10}
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Explain the decision and next steps (at least 10 characters)."
        />
      </label>
      {error && (
        <p role="alert" className="mt-3 text-red-600">
          {error}
        </p>
      )}
    </Modal>
  );
}

export function CoordinatorAdviserChanges() {
  const [selected, setSelected] = useState<Change | null>(null);
  const query = useQuery({
    queryKey: ["coordinator-adviser-changes"],
    queryFn: () =>
      apiClient.get<{ requests: Change[] }>("/api/adviser-changes"),
  });
  const pending =
    query.data?.requests.filter((request) => request.status === "PENDING") ||
    [];
  return (
    <section
      className={`${panel} mb-5`}
      aria-label="Adviser reassignment requests"
    >
      <h2 className="text-lg font-bold">
        Adviser reassignment requests{" "}
        {pending.length > 0 && `(${pending.length})`}
      </h2>
      {query.isPending ? (
        <p role="status">Loading requests…</p>
      ) : query.isError ? (
        <p role="alert">
          Unable to load reassignment requests.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </p>
      ) : pending.length === 0 ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          No adviser changes are awaiting your review.
        </p>
      ) : (
        pending.map((request) => (
          <div
            key={request.id}
            className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <p className="font-semibold">
                {researchProjectLabel(request.research)}
              </p>
              <AffectedResearchers research={request.research} />
              <p className="text-sm">
                {request.kind === "ADVISER_WITHDRAWAL"
                  ? "Adviser ended assignment"
                  : "Student requested change"}{" "}
                · {name(request.requestedBy)} ·{" "}
                {new Date(request.createdAt).toLocaleDateString()}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--color-text-secondary)]">
                {request.reason}
              </p>
            </div>
            <button
              type="button"
              className={`${button} shrink-0`}
              onClick={() => setSelected(request)}
            >
              Review reassignment
            </button>
          </div>
        ))
      )}
      {selected && (
        <ChangeReview
          key={selected.id}
          request={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}

export function EndAdvisingAssignment({
  researchId,
  onEnded,
}: {
  researchId: string;
  onEnded: () => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      await apiClient.post(`/api/research/${researchId}/adviser-withdrawal`, {
        reason: "OTHER",
        note: note.trim(),
      });
      setOpen(false);
      onEnded();
      await refreshAssignments(client);
    } catch (error: any) {
      setError(error.message || "Unable to end this assignment.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={`${button} text-red-600`}
        onClick={() => setOpen(true)}
      >
        End advising assignment
      </button>
      <Modal
        isOpen={open}
        onClose={() => {
          if (!saving) setOpen(false);
        }}
        title="End advising assignment"
        subtitle="The researchers will be notified and the coordinator will arrange reassignment."
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={button}
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`${button} text-red-600`}
              disabled={saving || note.trim().length < 10}
              onClick={() => void submit()}
            >
              {saving ? "Ending…" : "End assignment"}
            </button>
          </div>
        }
      >
        <p className="text-sm">
          This ends your assignment immediately and cancels future
          consultations. Previous reviews, consultations, and research records
          are preserved.
        </p>
        <label className="mt-4 block">
          Reason and next steps
          <textarea
            className={field}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={5}
            minLength={10}
            maxLength={1500}
            placeholder="Provide a reason (at least 10 characters)."
          />
        </label>
        {error && (
          <p role="alert" className="mt-3 text-red-600">
            {error}
          </p>
        )}
      </Modal>
    </>
  );
}
