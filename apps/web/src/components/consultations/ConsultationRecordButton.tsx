import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { apiClient } from "@/lib/api-client";
import type { ConsultationProof } from "@/lib/consultation-store";
import { useAuth } from "@/providers/auth-provider";
import { useRefreshConsultations } from "./ConsultationMeetingForm";

type RecordView = {
  title: string;
  project: string;
  scheduledStart: string;
  scheduledEnd: string;
  proof: ConsultationProof | null;
  reviewers: { id: string; name: string }[];
  facultyHost?: string | null;
  participants?: string[];
  reviewerKind?: string;
  defaultReviewerId?: string | null;
  actualTimes?: { actualStart: string; actualEnd: string; source?: string } | null;
  canReview: boolean;
  details: {
    revision: number;
    actualStart: string;
    actualEnd: string;
    summary: string;
    nextSteps: string;
    targetDate?: string | null;
    actualTimeSource?: string;
    submittedBy: string;
    reviewerId: string;
    reviewer: string;
    correction: string | null;
  } | null;
};

type RecordAction =
  | { action: "submit"; revision: number; summary: string; nextSteps: string; reviewerId: string;
      targetDate: string | null; actualStart?: string; actualEnd?: string }
  | { action: "confirm"; revision: number }
  | { action: "request_correction"; revision: number; correction: string };

const dateTime = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila",
});
const formatDate = (value: string) => dateTime.format(new Date(value));
const range = (start: string, end: string) => `${formatDate(start)} – ${formatDate(end)}`;
const scheduleRange = (start: string, end: string) => {
  const day = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" });
  const clock = new Intl.DateTimeFormat("en-PH", { timeStyle: "short", timeZone: "Asia/Manila" });
  return day.format(new Date(start)) === day.format(new Date(end))
    ? `${day.format(new Date(start))} · ${clock.format(new Date(start))} – ${clock.format(new Date(end))} (PH)`
    : `${range(start, end)} PH time`;
};
const phInput = (value: string) => new Date(Date.parse(value) + 8 * 60 * 60_000).toISOString().slice(0, 16);
const timeSource = (source?: string) => source === "GOOGLE_MEET" ? "From Google Meet"
  : source === "FACULTY_ENTERED" ? "Faculty-entered time" : "Time source not recorded";
const field = "min-h-11 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-normal";
const fieldLabel = "grid min-w-0 gap-1.5 font-medium";
const statusLabels = {
  awaiting_confirmation: "Awaiting confirmation",
  correction_requested: "Correction requested",
  confirmed: "Completed · Record confirmed",
};

export function ConsultationRecordButton({ id, status, scheduledStart, proof }: {
  id: string;
  status: string;
  scheduledStart?: string;
  proof?: ConsultationProof | null;
}) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const linked = params.get("record") === "1" && params.get("consultationId") === id;
  const [manualOpen, setManualOpen] = useState(false);
  const [dismissedLink, setDismissedLink] = useState<string>();
  const open = manualOpen || (linked && dismissedLink !== search);
  const state = status.toLowerCase();
  if (!proof && state !== "completed" &&
      !(["scheduled", "ongoing"].includes(state) && scheduledStart && Date.parse(scheduledStart) <= Date.now())) return null;
  return <>
    {proof && <span className="text-xs text-[var(--color-text-secondary)]">
      {statusLabels[proof.status]}{proof.status === "confirmed" ? ` · ${proof.durationMinutes} min` : ""}
    </span>}
    <Button type="button" size="sm" variant="secondary" onClick={() => setManualOpen(true)}>
      {proof && "needsAction" in proof && proof.needsAction
        ? proof.status === "correction_requested" ? "Revise consultation record" : "Review consultation record"
        : "Consultation record"}
    </Button>
    {open && <RecordDialog id={id} onClose={() => { setManualOpen(false); setDismissedLink(search); }} />}
  </>;
}

function RecordDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const client = useQueryClient();
  const refresh = useRefreshConsultations();
  const endpoint = `/api/consultations/${id}/record`;
  const key = ["consultation-record", user?.id, user?.college?.id, pathname, id];
  const query = useQuery({
    queryKey: key,
    queryFn: () => apiClient.get<RecordView>(endpoint),
    retry: false,
    gcTime: 0,
  });
  const record = query.data;
  const details = record?.details;
  const proof = record?.proof;
  const manualTimes = !record?.actualTimes || (record.actualTimes.source ?? details?.actualTimeSource ?? "GOOGLE_MEET") !== "GOOGLE_MEET";
  const confirmer = record?.reviewerKind === "participant" ? "Participant" : "Student";
  const recordStatus = proof ? proof.status === "awaiting_confirmation"
    ? `Awaiting ${confirmer.toLowerCase()} confirmation` : statusLabels[proof.status] : "Awaiting record";
  const [correcting, setCorrecting] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [downloadBusy, setDownloadBusy] = useState(false);
  const action = useMutation({
    mutationFn: (payload: RecordAction) => apiClient.patch<RecordView>(endpoint, payload),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      setCorrecting(false);
      void refresh();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) || "");
    action.mutate({
      action: "submit", revision: details?.revision ?? 0,
      summary: value("summary"), nextSteps: value("nextSteps"), reviewerId: value("reviewerId"),
      targetDate: value("targetDate") || null,
      ...(manualTimes ? {
        actualStart: new Date(`${value("actualStart")}:00+08:00`).toISOString(),
        actualEnd: new Date(`${value("actualEnd")}:00+08:00`).toISOString(),
      } : {}),
    });
  }

  async function download(format: "proof" | "full") {
    if (proof?.status !== "confirmed") return;
    setDownloadError("");
    setDownloadBusy(true);
    try {
      const blob = await apiClient.file(`${endpoint}/pdf?format=${format}`, { expectedMimeType: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${proof.reference}-${format}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "The PDF could not be downloaded.");
    } finally {
      setDownloadBusy(false);
    }
  }

  return <Modal isOpen onClose={onClose} title="Consultation record" subtitle={record?.title} maxWidth="xl">
    <div className="grid gap-4 text-sm">
      {query.isPending && <p role="status">Loading consultation record…</p>}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {record && <>
        <div className="grid gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 break-words font-semibold">{record.project || "Untitled research project"}</p>
            <span role="status" className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-xs font-medium">{recordStatus}</span>
          </div>
          <p className="break-words">Faculty · {record.facultyHost || "Assigned faculty"}</p>
          <p className="text-[var(--color-text-secondary)]">{scheduleRange(record.scheduledStart, record.scheduledEnd)}</p>
          {record.participants?.length ? <details className="text-[var(--color-text-secondary)]"><summary className="cursor-pointer">Participants ({record.participants.length})</summary><p className="mt-2 break-words">{record.participants.join(", ")}</p></details> : null}
        </div>
        {proof?.status === "confirmed" && <>
          <dl className="space-y-2">
            <div><dt className="font-semibold">Participant-confirmed time</dt><dd>{range(proof.actualStart, proof.actualEnd)} Philippine time · {proof.durationMinutes} min</dd></div>
            <div><dt className="font-semibold">Time source</dt><dd>{timeSource(proof.actualTimeSource)}</dd></div>
            <div><dt className="font-semibold">Submitted by</dt><dd>{proof.submittedBy} · {formatDate(proof.submittedAt)}</dd></div>
            <div><dt className="font-semibold">Confirmed by</dt><dd>{proof.confirmedBy} · {formatDate(proof.confirmedAt)}</dd></div>
            <div><dt className="font-semibold">Reference number</dt><dd className="break-all">{proof.reference}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={downloadBusy} onClick={() => void download("proof")}>Download proof PDF</Button>
            {details && <Button size="sm" variant="secondary" disabled={downloadBusy} onClick={() => void download("full")}>Download full record PDF</Button>}
          </div>
        </>}
        {!proof && !record.reviewers.length && <p>Waiting for faculty to submit the record.</p>}
        {proof?.status === "awaiting_confirmation" && !record.canReview && <p>
          {details ? `Waiting for ${details.reviewer} to confirm.` : "Waiting for the selected participant to confirm."}
        </p>}
        {details && <>
          {proof?.status !== "confirmed" && <p>
            Reported time · {range(details.actualStart, details.actualEnd)} Philippine time · {Math.max(1, Math.round((Date.parse(details.actualEnd) - Date.parse(details.actualStart)) / 60_000))} min<br />
            {timeSource(details.actualTimeSource)}<br />
            Submitted by {details.submittedBy} · Confirmation requested from {details.reviewer}
          </p>}
          <dl className="space-y-2">
            <div><dt className="font-semibold">Discussion summary</dt><dd className="whitespace-pre-wrap break-words">{details.summary}</dd></div>
            <div><dt className="font-semibold">Agreed tasks</dt><dd className="whitespace-pre-wrap break-words">{details.nextSteps || "None recorded"}</dd></div>
            {details.targetDate && <div><dt className="font-semibold">Target date</dt><dd>{new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" }).format(new Date(`${details.targetDate}T00:00:00+08:00`))}</dd></div>}
            {details.correction && <div><dt className="font-semibold">Requested correction</dt><dd className="whitespace-pre-wrap break-words">{details.correction}</dd></div>}
          </dl>
        </>}
        {record.reviewers.length > 0 && <form key={details?.revision ?? 0} onSubmit={submit} className="grid gap-4">
          {!manualTimes && record.actualTimes ? <p className="rounded-xl border border-[var(--color-border)] p-4 leading-relaxed">
            <strong>Actual time</strong> · {range(record.actualTimes.actualStart, record.actualTimes.actualEnd)} Philippine time · {Math.max(1, Math.round((Date.parse(record.actualTimes.actualEnd) - Date.parse(record.actualTimes.actualStart)) / 60_000))} min
            <br />{timeSource(record.actualTimes.source ?? details?.actualTimeSource ?? "GOOGLE_MEET")}
          </p> : <div className="grid gap-3 rounded-xl border border-[var(--color-border)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">Actual time <span className="font-normal text-[var(--color-text-secondary)]">(PH)</span></p>
              <Button size="sm" variant="ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>Check Meet</Button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={fieldLabel}>Start<input className={field} type="datetime-local" name="actualStart" required max={phInput(new Date().toISOString())} defaultValue={details ? phInput(details.actualStart) : ""} /></label>
              <label className={fieldLabel}>End<input className={field} type="datetime-local" name="actualEnd" required max={phInput(new Date().toISOString())} defaultValue={details ? phInput(details.actualEnd) : ""} /></label>
            </div>
            <p className="text-xs leading-relaxed text-[var(--color-text-secondary)]">No Meet times yet. Your entries will be saved as faculty-entered.</p>
          </div>}
          <label className={fieldLabel}>Discussion summary<textarea className={`${field} min-h-20 resize-y`} rows={2} name="summary" maxLength={1000} required placeholder="Key feedback and decisions" defaultValue={details?.summary} /></label>
          <label className={fieldLabel}>Agreed tasks<textarea className={`${field} min-h-20 resize-y`} rows={2} name="nextSteps" maxLength={1000} placeholder="What happens next?" defaultValue={details?.nextSteps} /></label>
          <div className="grid gap-4 sm:grid-cols-2">
          <label className={fieldLabel}>Target date (optional)<input className={field} type="date" name="targetDate" defaultValue={details?.targetDate ?? ""} /></label>
          <label className={fieldLabel}>{confirmer} confirmation<select className={field} name="reviewerId" required defaultValue={
            record.reviewers.find(({ id: reviewerId }) => reviewerId === details?.reviewerId)?.id ??
            record.defaultReviewerId ??
            (record.reviewers.length === 1 ? record.reviewers[0].id : "")
          }>
            <option value="">Choose an invited participant</option>
            {record.reviewers.map(({ id: reviewerId, name }) => <option key={reviewerId} value={reviewerId}>{name}</option>)}
          </select></label>
          </div>
          <div className="border-t border-[var(--color-border)] pt-4">
            <Button className="w-full" type="submit" disabled={action.isPending}>{details ? "Resubmit for confirmation" : "Send record for confirmation"}</Button>
          </div>
        </form>}
        {record.canReview && details && (
          correcting ? <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            const correction = String(new FormData(event.currentTarget).get("correction") || "");
            action.mutate({ action: "request_correction", revision: details.revision, correction });
          }}>
            <label className="grid gap-1">What needs to change?<textarea className={field} name="correction" required maxLength={500} /></label>
            <div className="flex gap-2">
              <Button type="submit" disabled={action.isPending}>Send correction request</Button>
              <Button type="button" variant="secondary" onClick={() => setCorrecting(false)}>Back</Button>
            </div>
          </form> : <div className="space-y-2"><p>Confirm the record is accurate, or request a correction.</p><div className="flex flex-wrap gap-2">
            <Button disabled={action.isPending} onClick={() => action.mutate({ action: "confirm", revision: details.revision })}>Confirm record</Button>
            <Button variant="secondary" disabled={action.isPending} onClick={() => setCorrecting(true)}>Request correction</Button>
          </div></div>
        )}
      </>}
      {action.error && <p role="alert">{action.error.message} <Button size="sm" variant="ghost" onClick={() => {
        action.reset();
        setCorrecting(false);
        void query.refetch();
      }}>Reload record</Button></p>}
      {downloadError && <p role="alert">{downloadError}</p>}
    </div>
  </Modal>;
}
