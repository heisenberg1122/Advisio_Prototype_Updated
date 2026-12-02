import { useCallback, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/providers/auth-provider";
import { researchProjectLabel } from "@/lib/research-participation";
import { useConsultationRecipients, useRefreshConsultations, type ConsultationProject } from "./ConsultationMeetingForm";

const inputClass = "h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[var(--color-text-primary)] focus-visible:outline focus-visible:outline-[var(--color-primary)]";

export function ConsultationBooking({ projectId, projects = [] }: { projectId?: string; projects?: ConsultationProject[] }) {
  const { user } = useAuth();
  const refresh = useRefreshConsultations();
  const [isOpen, setIsOpen] = useState(false);
  const [projectChoice, setProjectChoice] = useState(projectId || "");
  const selectedProjectId = projectChoice || (projects.length === 1 ? projects[0].id : "");
  const selectedProject = projects.find(({ id }) => id === selectedProjectId);
  const [notice, setNotice] = useState("");
  const [adviserChoice, setAdviserChoice] = useState("");
  const [date, setDate] = useState("");
  const [duration, setDuration] = useState(60);
  const [startTime, setStartTime] = useState("");
  const [customTime, setCustomTime] = useState("");
  const advisers = useConsultationRecipients(selectedProjectId, { adviser: true, enabled: isOpen });
  const adviserOptions = advisers.data?.recipients || [];
  const adviserId = adviserOptions.find(({ id }) => id === adviserChoice)?.id || (adviserOptions.length === 1 ? adviserOptions[0].id : "");
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const canCheckTimes = Boolean(selectedProjectId && adviserId && date && date >= today);
  const times = useQuery({
    queryKey: ["consultation-availability", user?.id, user?.college?.id, selectedProjectId, adviserId, date, duration],
    enabled: isOpen && canCheckTimes,
    queryFn: () => apiClient.get<{ slots: string[] }>("/api/consultations/availability", {
      params: { researchId: selectedProjectId, adviserId, date, duration },
    }),
    refetchInterval: 15_000,
  });
  const slots = times.data?.slots || [];
  const chosenStart = startTime === "custom" ? new Date(`${date}T${customTime}:00+08:00`) : new Date(startTime);
  const canSubmit = canCheckTimes && Number.isFinite(+chosenStart) && +chosenStart > Date.now()
    && (startTime === "custom" ? Boolean(customTime) : slots.includes(startTime));
  const close = useCallback(() => setIsOpen(false), []);
  const booking = useMutation({
    mutationFn: async (fields: FormData) => {
      if (!selectedProjectId) throw new Error("Select a research project first.");
      if (!adviserId) throw new Error("Choose an assigned adviser first.");
      const title = String(fields.get("topic") ?? "").trim();
      if (!title) throw new Error("Enter a discussion topic.");
      const start = new Date(startTime === "custom" ? `${date}T${customTime}:00+08:00` : startTime);
      if (!Number.isFinite(+start) || +start <= Date.now() ||
          (startTime !== "custom" && !times.data?.slots.includes(startTime))) {
        throw new Error("Choose a consultation start time in the future.");
      }

      return apiClient.post("/api/consultations", {
        researchId: selectedProjectId,
        adviserId,
        title,
        description: fields.get("description"),
        scheduledStart: start.toISOString(),
        scheduledEnd: new Date(start.getTime() + duration * 60_000).toISOString(),
      });
    },
    onSuccess: () => {
      close();
      setNotice("Request sent. Awaiting adviser approval.");
      void refresh();
    },
    onError: () => { void times.refetch(); },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!booking.isPending) booking.mutate(new FormData(event.currentTarget));
  }

  return (
    <div className="min-w-0">
      <Button
        type="button"
        aria-haspopup="dialog"
        size="lg"
        className="w-full sm:w-auto"
        isLoading={booking.isPending}
        loadingText="Sending request..."
        onClick={() => {
          booking.reset();
          setNotice("");
          setIsOpen(true);
        }}
      >
        <span className="sm:hidden">Book session</span>
        <span className="hidden sm:inline">Book a Consultation Session</span>
      </Button>
      {notice && <p role="status" className="mt-2 text-sm text-[var(--color-text-secondary)]">{notice}</p>}
      <Modal
        isOpen={isOpen}
        onClose={() => { if (!booking.isPending) close(); }}
        title="Book a Consultation Session"
        subtitle="Your adviser will review and confirm the schedule."
      >
        <form onSubmit={submit} className="flex flex-col gap-4 text-sm">
          {projects.length > 1 ? <label className="flex flex-col gap-1 font-semibold">
            Research project
            <select required className={inputClass} value={selectedProjectId} onChange={(event) => {
              setProjectChoice(event.target.value);
              setAdviserChoice("");
              setStartTime("");
              setCustomTime("");
            }}>
              <option value="">Choose a research project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{researchProjectLabel(project)}</option>)}
            </select>
          </label> : selectedProject ? <p><strong>Research project:</strong> {researchProjectLabel(selectedProject)}</p>
            : !selectedProjectId && <p role="status">Select an active research project before booking a consultation.</p>}
          <label className="flex flex-col gap-1 font-semibold">
            Assigned adviser
            <select disabled={!selectedProjectId || advisers.isPending || advisers.isError || !adviserOptions.length} value={adviserId} onChange={(event) => { setAdviserChoice(event.target.value); setStartTime(""); setCustomTime(""); }} className={inputClass} required>
              <option value="">Choose an adviser</option>
              {advisers.data?.recipients.map((adviser) => <option key={adviser.id} value={adviser.id}>{adviser.name}</option>)}
            </select>
          </label>
          {advisers.isError && <p role="alert">{advisers.error.message}</p>}
          {selectedProjectId && advisers.isPending && <p role="status">Loading assigned advisers…</p>}
          {advisers.isSuccess && !adviserOptions.length && <p role="status">No active adviser is assigned to this project. Complete adviser selection before booking.</p>}
          <label className="flex flex-col gap-1 font-semibold">
            Discussion topic
            <input name="topic" required maxLength={200} placeholder="e.g. Review Chapter 3" className={inputClass} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 font-semibold">
              Preferred date
              <input value={date} min={today} onChange={(event) => { setDate(event.target.value); setStartTime(""); setCustomTime(""); }} type="date" required className={inputClass} />
            </label>
            <label className="flex flex-col gap-1 font-semibold">
              Duration
              <select value={duration} onChange={(event) => { setDuration(Number(event.target.value)); setStartTime(""); setCustomTime(""); }} className={inputClass}>
                {[30, 45, 60].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
              </select>
            </label>
          </div>
          {startTime !== "custom" && <label className="flex flex-col gap-1 font-semibold">
            Available start time
            <select disabled={!canCheckTimes || times.isPending || times.isError || !slots.length} className={inputClass} value={startTime} onChange={(event) => setStartTime(event.target.value)} required>
              <option value="">Choose a time</option>
              {times.data?.slots.map((slot) => <option key={slot} value={slot}>{new Date(slot).toLocaleTimeString("en-PH", {
                hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila",
              })}</option>)}
            </select>
          </label>}
          {!adviserId && <p className="text-[var(--color-text-secondary)]">{selectedProjectId ? "An assigned adviser is needed to check times." : "Select a research project to check its adviser and times."}</p>}
          {adviserId && !date && <p className="text-[var(--color-text-secondary)]">Choose a date to see suggested openings.</p>}
          {date && date < today && <p role="alert">Choose today or a future date.</p>}
          {canCheckTimes && <Button type="button" variant="secondary" onClick={() => { setStartTime(startTime === "custom" ? "" : "custom"); setCustomTime(""); }}>
            {startTime === "custom" ? "Use suggested times" : "Request another time"}
          </Button>}
          {startTime === "custom" && <label className="flex flex-col gap-1 font-semibold">
            Preferred start time
            <input type="time" value={customTime} onChange={(event) => setCustomTime(event.target.value)} className={inputClass} required />
          </label>}
          {canCheckTimes && times.isPending && <p role="status">Checking Advisio bookings…</p>}
          {canCheckTimes && times.isSuccess && !slots.length && <p role="status">No suggested openings for this date and duration. Choose another date or use “Request another time” for adviser review.</p>}
          {canCheckTimes && times.isError && <div role="alert"><p>{times.error.message}</p><Button type="button" variant="secondary" onClick={() => void times.refetch()}>Retry available times</Button></div>}
          <label className="flex flex-col gap-1 font-semibold">Description (optional)
            <textarea name="description" maxLength={5000} rows={3} className={inputClass} />
          </label>
          <p className="text-[var(--color-text-secondary)]">Times are in Philippine time. Openings are based on Advisio bookings and still need adviser approval.</p>
          {booking.error && <p role="alert" className="text-red-700 dark:text-red-300">{booking.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="lg" variant="secondary" onClick={close}>Cancel</Button>
            <Button type="submit" size="lg" isLoading={booking.isPending}
              disabled={!canSubmit}>Send request</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
