import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AcademicDetails } from "@research-management/validations";
import { apiClient } from "@/lib/api-client";
import {
  academicButton,
  academicInput,
} from "@/components/workflow/AcademicFields";

export type AcademicEnrollment = {
  id: string;
  status: string;
  academicDetails: AcademicDetails;
  academicVerifiedAt: string;
  isCurrentAcademic: boolean;
  workflow: { name: string };
  correctionRequest: string | null;
};
export type AcademicProfile = {
  current: AcademicEnrollment | null;
  history: AcademicEnrollment[];
  selfReport: { yearLevel: string; section: string; interests: string[] };
};

function AcademicProfileEditor({
  data,
  refresh,
}: {
  data: AcademicProfile;
  refresh: () => Promise<void>;
}) {
  const verified = data.current?.academicDetails;
  const [editing, setEditing] = useState(false);
  const [year, setYear] = useState(
    verified?.yearLevel || data.selfReport.yearLevel,
  );
  const [section, setSection] = useState(
    verified?.section || data.selfReport.section,
  );
  const [interests, setInterests] = useState(
    data.selfReport.interests.join(", "),
  );
  const [correction, setCorrection] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = verified
    ? [
        ["Research course", verified.researchCourse],
        ["Year level", verified.yearLevel],
        ["Semester", verified.academicTerm],
        ["Academic year", verified.academicYear],
        ["Section", verified.section],
      ]
    : [
        ["Year level", data.selfReport.yearLevel],
        ["Section", data.selfReport.section],
      ];
  return (
    <section className="space-y-4" aria-labelledby="student-academic-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="student-academic-title" className="text-lg font-bold">
            Academic details
          </h2>
          <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
            {verified
              ? `Verified by faculty · ${data.current!.workflow.name}`
              : "Self-reported until your faculty approves an enrollment."}
          </p>
        </div>
        {!editing && (
          <button
            type="button"
            className="text-sm font-semibold text-[var(--color-primary)]"
            onClick={() => setEditing(true)}
          >
            {verified ? "Edit interests" : "Add or edit details"}
          </button>
        )}
      </div>
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-[var(--color-text-secondary)]">
              {label}
            </dt>
            <dd className="mt-1 text-sm font-medium">
              {value || "Not added yet"}
            </dd>
          </div>
        ))}
        {!editing && (
          <div className="sm:col-span-2">
            <dt className="text-xs text-[var(--color-text-secondary)]">
              Research interests
            </dt>
            <dd className="mt-1 text-sm">
              {data.selfReport.interests.join(", ") || "Not added yet"}
            </dd>
          </div>
        )}
      </dl>
      {editing && (
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setMessage("");
            try {
              await apiClient.patch("/api/workflows/academics/me", {
                yearLevel: verified?.yearLevel ?? year,
                section: verified?.section ?? section,
                interests: interests
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean),
              });
              setEditing(false);
              await refresh();
              setMessage("Academic profile saved.");
            } catch (error) {
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Changes could not be saved.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {!verified && (
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                Year level
                <input
                  className={academicInput}
                  value={year}
                  maxLength={50}
                  onChange={(e) => setYear(e.target.value)}
                  placeholder="e.g. 4th year"
                />
              </label>
              <label className="text-sm">
                Section
                <input
                  className={academicInput}
                  value={section}
                  maxLength={50}
                  onChange={(e) => setSection(e.target.value)}
                  placeholder="e.g. IT4A"
                />
              </label>
            </div>
          )}
          <label className="block text-sm">
            Research interests
            <textarea
              className={academicInput}
              value={interests}
              onChange={(e) => setInterests(e.target.value)}
              placeholder="Separate interests with commas"
              maxLength={2019}
            />
          </label>
          <div className="flex gap-3">
            <button disabled={busy} className={academicButton}>
              {busy ? "Saving…" : "Save academic profile"}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {verified && (
        <div>
          {data.current!.correctionRequest ? (
            <p className="text-sm text-[var(--color-text-secondary)]">
              Correction requested. Your faculty will review it.
            </p>
          ) : (
            <button
              type="button"
              className="text-sm font-semibold text-[var(--color-primary)]"
              onClick={() => setCorrection(!correction)}
            >
              Request a correction
            </button>
          )}
          {correction && !data.current!.correctionRequest && (
            <form
              className="mt-3 space-y-3"
              onSubmit={async (event) => {
                event.preventDefault();
                setBusy(true);
                setMessage("");
                try {
                  await apiClient.post(
                    `/api/workflows/academics/${data.current!.id}/correction`,
                    { message: reason },
                  );
                  setCorrection(false);
                  await refresh();
                } catch (error) {
                  setMessage(
                    error instanceof Error
                      ? error.message
                      : "Request could not be sent.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label className="block text-sm">
                What needs correcting?
                <textarea
                  className={academicInput}
                  required
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button className={academicButton} disabled={busy}>
                Send to faculty
              </button>
            </form>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {data.history.length > 0 && (
        <details className="border-t border-[var(--color-border)] pt-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Enrollment history ({data.history.length})
          </summary>
          <ul className="mt-3 space-y-3">
            {data.history.map((entry) => (
              <li key={entry.id} className="text-sm">
                <p className="font-medium">
                  {entry.academicDetails.researchCourse}
                  {entry.isCurrentAcademic && entry.status === "ACTIVE"
                    ? " · Current"
                    : ""}
                </p>
                <p className="text-[var(--color-text-secondary)]">
                  {entry.academicDetails.yearLevel} ·{" "}
                  {entry.academicDetails.academicTerm} ·{" "}
                  {entry.academicDetails.academicYear}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function StudentAcademicDetails({ userId }: { userId: string }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["student-academics", userId],
    queryFn: () =>
      apiClient.get<AcademicProfile>("/api/workflows/academics/me"),
  });
  if (query.isPending)
    return <p className="text-sm">Loading academic details…</p>;
  if (query.isError)
    return (
      <p role="alert" className="text-sm">
        Academic details could not be loaded.{" "}
        <button onClick={() => void query.refetch()}>Try again</button>
      </p>
    );
  return (
    <AcademicProfileEditor
      key={`${userId}-${JSON.stringify(query.data)}`}
      data={query.data}
      refresh={async () => {
        await client.invalidateQueries({
          queryKey: ["student-academics", userId],
        });
        window.dispatchEvent(new Event("academic-profile-updated"));
      }}
    />
  );
}
