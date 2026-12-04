import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/providers/auth-provider";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useRefreshConsultations } from "./ConsultationMeetingForm";

type Attendance = {
  title: string;
  location: string;
  directions: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  status: string;
  canOpen: boolean;
  canVerify: boolean;
  canShowQr: boolean;
  ownAttendance: string | null;
  verifier: string | null;
  confirmedAt: string | null;
  outcomeReason: string | null;
  hasPhoto: boolean;
  attended: number;
  invited: number;
  roster: { userId: string; name: string; method: string | null; present: boolean; absent: boolean }[];
};

type Action = { action: "open" | "complete" } |
  { action: "preview_scan" | "scan"; code: string } |
  { action: "manual"; studentId: string; reason: string } |
  { action: "did_not_take_place"; reason: string };

const statusLabels: Record<string, string> = {
  REQUESTED: "Awaiting approval", SCHEDULED: "Scheduled",
  AWAITING_CONFIRMATION: "Awaiting confirmation", COMPLETED: "Completed",
  DID_NOT_TAKE_PLACE: "Did not take place", CANCELLED: "Cancelled", DECLINED: "Declined",
};
const dateTime = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila",
});
const inputStyle = "w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2";

function AttendanceScanner({ onScan }: { onScan: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [camera, setCamera] = useState(false);
  const handleCameraScan = useEffectEvent(onScan);

  useEffect(() => {
    if (!camera) return;
    let closed = false;
    let stream: MediaStream | undefined;
    let frame = 0;
    async function start() {
      try {
        if (!navigator.mediaDevices) throw new Error("Camera unavailable");
        const { default: decode } = await import("jsqr");
        if (closed) return;
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (closed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const preview = video.current!;
        preview.srcObject = stream;
        await preview.play();
        if (closed) return;
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        let lastScan = 0;
        const tick = (now: number) => {
          if (now - lastScan >= 120 && preview.videoWidth && preview.readyState >= 2) {
            lastScan = now;
            canvas.width = Math.min(preview.videoWidth, 800);
            canvas.height = Math.round(preview.videoHeight * canvas.width / preview.videoWidth);
            context.drawImage(preview, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const result = decode(pixels.data, pixels.width, pixels.height);
            if (result) {
              setCamera(false);
              handleCameraScan(result.data);
              return;
            }
          }
          frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      } catch {
        if (!closed) {
          setError("Camera access is unavailable. Allow camera access, upload a QR image, or use manual attendance.");
          setCamera(false);
        }
      }
    }
    void start();
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [camera]);

  async function scanImage(file?: File) {
    if (!file) return;
    setError("");
    try {
      const { default: decode } = await import("jsqr");
      const image = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = decode(pixels.data, pixels.width, pixels.height);
      if (!result) throw new Error("No QR found");
      onScan(result.data);
    } catch {
      setError("No readable QR was found. Ask the student to show a fresh QR code.");
    }
  }

  return <div className="grid gap-3">
    {camera ? <>
      <video ref={video} playsInline muted className="aspect-video w-full rounded-xl bg-black object-contain" aria-label="Camera preview" />
      <Button variant="secondary" onClick={() => setCamera(false)}>Stop camera</Button>
    </> : <Button onClick={() => { setError(""); setCamera(true); }}>Scan QR Code</Button>}
    <label className="grid gap-1">Scan a QR image
      <input type="file" accept="image/*" className={inputStyle} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        setCamera(false);
        void scanImage(file);
      }} />
    </label>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ConsultationAttendanceButton({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const linked = params.get("consultationId") === id && params.get("attendance") === "1";
  const close = () => {
    setOpen(false);
    if (linked) {
      const next = new URLSearchParams(params);
      next.delete("attendance");
      setParams(next, { replace: true });
    }
  };
  return <>
    <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>Face-to-face details</Button>
    {(open || linked) && <AttendanceDialog id={id} onClose={close} />}
  </>;
}

function AttendanceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { user } = useAuth();
  const endpoint = `/api/consultations/${id}/attendance`;
  const refresh = useRefreshConsultations();
  const attendance = useQuery({
    queryKey: ["consultation-attendance", user?.id, user?.college?.id, id],
    queryFn: () => apiClient.get<Attendance>(endpoint),
    refetchInterval: 4000,
  });
  const [screen, setScreen] = useState<"details" | "scanner" | "review" | "manual" | "outcome">("details");
  const [scanned, setScanned] = useState<{ code: string; name: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [studentId, setStudentId] = useState("");
  const [photo, setPhoto] = useState<File>();
  const [photoError, setPhotoError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const qr = useMutation({
    mutationFn: () => apiClient.post<{ image: string; expiresAt: string }>(`${endpoint}/qr`, {}),
    onSuccess: () => setNow(Date.now()),
  });
  const save = useMutation<{ message?: string; scannedName?: string }, Error, Action>({
    mutationFn: (input: Action) => {
      if (input.action === "complete" && photo) {
        const body = new FormData();
        body.set("action", input.action);
        body.set("photo", photo);
        return apiClient.upload<{ message: string }>(endpoint, body);
      }
      return apiClient.post<{ message?: string; scannedName?: string }>(endpoint, input);
    },
    onSuccess: (result, input) => {
      if (input.action === "preview_scan" && "scannedName" in result && result.scannedName) {
        setScanned({ name: result.scannedName, code: input.code });
        return;
      }
      setScanned(null);
      setNotice(result.message || "");
      setScreen("details");
      setReason("");
      void attendance.refetch();
      void refresh();
    },
  });
  const view = attendance.data;
  const remaining = qr.data ? Math.max(0, Math.ceil((Date.parse(qr.data.expiresAt) - now) / 1000)) : 0;

  function selectPhoto(file?: File) {
    if (!file) return;
    if (file.size > 5_000_000 || !["image/jpeg", "image/png"].includes(file.type)) {
      setPhotoError("Choose a JPEG or PNG photo up to 5 MB.");
      return;
    }
    setPhoto(file);
    setPhotoError("");
  }

  async function downloadPhoto() {
    setPhotoError("");
    try {
      const file = await apiClient.file(`${endpoint}/photo`);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.type === "image/png" ? "consultation-photo.png" : "consultation-photo.jpg";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : "Unable to download the photo.");
    }
  }

  return <Modal isOpen onClose={onClose} title="Face-to-face consultation" subtitle={view?.title} maxWidth="lg">
    <div className="grid gap-4 text-sm">
      {attendance.isPending && <p role="status">Loading attendance…</p>}
      {attendance.error && <p role="alert">{attendance.error.message}</p>}
      {view && <>
        <div className="grid gap-1 rounded-xl border border-[var(--color-border)] p-4">
          <p className="font-semibold">{statusLabels[view.status] || view.status}</p>
          <p>{view.location}</p>
          {view.directions && <p>{view.directions}</p>}
          <p>{dateTime.format(new Date(view.scheduledStart))} to {dateTime.format(new Date(view.scheduledEnd))} Philippine time</p>
          {view.verifier && <p>Faculty verifier · {view.verifier}</p>}
        </div>
        {view.canOpen && <Button isLoading={save.isPending} onClick={() => save.mutate({ action: "open" })}>End and verify attendance</Button>}
        {view.canShowQr && <div className="grid justify-items-center gap-2">
          {qr.data && remaining > 0 && <>
            <img alt="Your consultation attendance QR code" width={280} height={280} src={qr.data.image} />
            <p>Show this to {view.verifier || "the faculty verifier"}. Expires in {remaining}s.</p>
          </>}
          <Button isLoading={qr.isPending} onClick={() => qr.mutate()}>{qr.data ? "Generate a new QR" : "Show my QR"}</Button>
          {qr.error && <p role="alert">{qr.error.message}</p>}
        </div>}
        {view.ownAttendance && <p>Your attendance · <strong>{view.ownAttendance}</strong></p>}
        {view.roster.length > 0 && (view.canVerify || view.confirmedAt) && <ul className="divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)]">
          {view.roster.map((student) => <li key={student.userId} className="flex justify-between gap-2 p-3">
            <span>{student.name}</span>
            <strong>{student.present ? student.method === "QR" ? "Present · QR verified" : "Present · Manual" : student.absent ? "Absent" : "Unverified"}</strong>
          </li>)}
        </ul>}
        {view.canVerify && screen === "details" && <div className="flex flex-wrap gap-2">
          <Button onClick={() => { save.reset(); setScreen("scanner"); }}>Scan student QR</Button>
          <Button variant="secondary" onClick={() => { save.reset(); setScreen("manual"); }}>Manual attendance</Button>
          {view.attended > 0 ? <Button variant="secondary" onClick={() => { save.reset(); setScreen("review"); }}>Review and sign off</Button>
            : <Button variant="secondary" onClick={() => { save.reset(); setScreen("outcome"); }}>Did not take place</Button>}
        </div>}
        {view.canVerify && screen === "scanner" && !scanned && (save.isPending ? <p role="status">Checking student QR…</p>
          : <AttendanceScanner onScan={(code) => save.mutate({ action: "preview_scan", code })} />)}
        {view.canVerify && scanned && <div className="grid gap-2">
          <p>Mark <strong>{scanned.name}</strong> as present?</p>
          <Button isLoading={save.isPending} onClick={() => save.mutate({ action: "scan", code: scanned.code })}>Confirm attendance</Button>
        </div>}
        {view.canVerify && screen === "manual" && <div className="grid gap-2">
          <label>Student<select className={inputStyle} value={studentId} onChange={(event) => setStudentId(event.target.value)}>
            <option value="">Select an unverified student</option>
            {view.roster.filter(({ present }) => !present).map(({ userId, name }) => <option key={userId} value={userId}>{name}</option>)}
          </select></label>
          <label>Reason<textarea className={inputStyle} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></label>
          <Button disabled={!studentId || !reason.trim()} isLoading={save.isPending} onClick={() => save.mutate({ action: "manual", studentId, reason })}>Mark present</Button>
        </div>}
        {view.canVerify && screen === "outcome" && <div className="grid gap-2">
          <label>Why did the consultation not take place?<textarea className={inputStyle} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></label>
          <Button disabled={!reason.trim()} isLoading={save.isPending} onClick={() => save.mutate({ action: "did_not_take_place", reason })}>Save outcome</Button>
        </div>}
        {view.canVerify && screen === "review" && <div className="grid gap-2">
          <p>{view.attended} of {view.invited} attended. The other invited students will be marked absent when you confirm.</p>
          <fieldset className="grid gap-2 rounded-xl border border-[var(--color-border)] p-3">
            <legend className="px-1 font-semibold">Photo evidence (optional)</legend>
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer rounded-lg border border-[var(--color-border)] px-3 py-2 focus-within:ring-2">
                Take photo<input className="sr-only" type="file" accept="image/jpeg,image/png" capture="environment" onChange={(event) => {
                  selectPhoto(event.target.files?.[0]); event.target.value = "";
                }} />
              </label>
              <label className="cursor-pointer rounded-lg border border-[var(--color-border)] px-3 py-2 focus-within:ring-2">
                Upload photo<input className="sr-only" type="file" accept="image/jpeg,image/png" onChange={(event) => {
                  selectPhoto(event.target.files?.[0]); event.target.value = "";
                }} />
              </label>
            </div>
            {photo && <div className="flex flex-wrap items-center gap-2">
              <span className="break-all">{photo.name}</span>
              <Button variant="secondary" size="sm" onClick={() => { setPhoto(undefined); setPhotoError(""); }}>Remove photo</Button>
            </div>}
          </fieldset>
          <p>Confirming signs off on the outcome using your Advisio account.</p>
          <Button isLoading={save.isPending} onClick={() => save.mutate({ action: "complete" })}>Confirm and complete</Button>
        </div>}
        {view.canVerify && screen !== "details" && <Button variant="secondary" disabled={save.isPending} onClick={() => {
          setScreen("details"); setScanned(null); setReason(""); setPhoto(undefined); setPhotoError(""); save.reset();
        }}>Back to attendance</Button>}
        {view.confirmedAt && <div className="grid gap-2 rounded-xl border border-[var(--color-border)] p-4">
          {view.status === "COMPLETED" && <strong>{view.attended} of {view.invited} attended</strong>}
          {view.outcomeReason && <p>{view.outcomeReason}</p>}
          <p>Signed off by {view.verifier} · {dateTime.format(new Date(view.confirmedAt))} Philippine time</p>
          {view.hasPhoto && <Button variant="secondary" onClick={() => void downloadPhoto()}>Download consultation photo</Button>}
        </div>}
      </>}
      {notice && <p role="status">{notice}</p>}
      {save.error && <p role="alert">{save.error.message}</p>}
      {photoError && <p role="alert">{photoError}</p>}
    </div>
  </Modal>;
}
