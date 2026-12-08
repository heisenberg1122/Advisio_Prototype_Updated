import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  academicDetailsSchema,
  workflowAcademicDefaultsSchema,
  type AcademicDetails,
} from "@research-management/validations";
import { apiClient } from "@/lib/api-client";
import {
  AcademicFields,
  academicButton,
  emptyAcademicDetails,
} from "./AcademicFields";

type Enrollment = {
  id: string;
  user: { firstName: string; lastName: string };
  academicDetails: AcademicDetails | null;
  isCurrentAcademic: boolean;
  academicVerifiedAt: string | null;
  correctionRequest: string | null;
};

function AcademicEditor({
  initial,
  title,
  onSave,
  enrollment,
}: {
  initial: AcademicDetails | null;
  title: string;
  onSave: (details: AcademicDetails, current: boolean) => Promise<void>;
  enrollment?: Enrollment;
}) {
  const [details, setDetails] = useState(initial || emptyAcademicDetails);
  const [current, setCurrent] = useState(
    enrollment?.isCurrentAcademic || false,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setMessage("");
        const parsed = (
          enrollment ? academicDetailsSchema : workflowAcademicDefaultsSchema
        ).safeParse(details);
        if (!parsed.success) {
          setMessage(parsed.error.issues[0].message);
          return;
        }
        setBusy(true);
        try {
          await onSave(parsed.data, current);
          setMessage("Academic details saved.");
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
      <h3 className="font-bold">{title}</h3>
      {!enrollment && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Set these once for this workflow. Students receive the course and
          semester when they join. Their year level and section come from their
          own profiles.
        </p>
      )}
      {enrollment?.correctionRequest && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Correction requested: {enrollment.correctionRequest}
        </p>
      )}
      <AcademicFields
        value={details}
        onChange={setDetails}
        disabled={busy}
        shared={!enrollment}
      />
      {enrollment && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={current}
            disabled={busy || enrollment.isCurrentAcademic}
            onChange={(e) => setCurrent(e.target.checked)}
          />
          Use as the student's current academic enrollment
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button className={academicButton} disabled={busy}>
          {busy
            ? "Saving…"
            : enrollment
              ? "Verify academic details"
              : "Save academic details"}
        </button>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </form>
  );
}

export function WorkflowAcademics({ workflowId }: { workflowId: string }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    queryKey: ["workflow-academics", workflowId],
    queryFn: () =>
      apiClient.get<{
        academicDefaults: AcademicDetails | null;
        enrollments: Enrollment[];
      }>(`/api/workflows/${workflowId}/academics`),
  });
  if (query.isPending) return <p>Loading academic details…</p>;
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  const refresh = () =>
    client.invalidateQueries({
      predicate: (q) => /workflow|academic/.test(JSON.stringify(q.queryKey)),
    });
  const student = query.data.enrollments.find((entry) => entry.id === selected);
  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-bold">Academic details</h3>
            <p className="mt-1 text-base text-[var(--color-text-secondary)]">
              Set once. Reused whenever a student joins.
            </p>
          </div>
          {query.data.academicDefaults && (
            <button
              type="button"
              className={academicButton}
              onClick={() => setEditing(!editing)}
            >
              {editing ? "Cancel editing" : "Edit academic details"}
            </button>
          )}
        </div>
        {query.data.academicDefaults && !editing && (
          <>
            <dl className="wa-settings-summary">
              <div>
                <dt>Research course</dt>
                <dd>{query.data.academicDefaults.researchCourse}</dd>
              </div>
              <div>
                <dt>Semester</dt>
                <dd>{query.data.academicDefaults.academicTerm}</dd>
              </div>
              <div>
                <dt>Academic year</dt>
                <dd>{query.data.academicDefaults.academicYear}</dd>
              </div>
            </dl>
            <p className="rounded-xl bg-[var(--color-surface-muted)] p-4 text-base">
              You’re ready to approve students. No need to enter these details
              for each request.
            </p>
          </>
        )}
      </section>
      {(!query.data.academicDefaults || editing) && (
        <AcademicEditor
          key={`${workflowId}-defaults`}
          initial={query.data.academicDefaults}
          title={
            query.data.academicDefaults
              ? "Edit academic details"
              : "Set up academic details"
          }
          onSave={async (details) => {
            await apiClient.patch(
              `/api/workflows/${workflowId}/academic-defaults`,
              details,
            );
            await refresh();
            setEditing(false);
          }}
        />
      )}
      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
        <h3 className="font-bold">Student academic records</h3>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          Review exceptions, corrections and current enrollment here.
        </p>
        <ul className="mt-4 divide-y divide-[var(--color-border)]">
          {query.data.enrollments.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div>
                <p className="text-sm font-semibold">
                  {entry.user.firstName} {entry.user.lastName}
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  {entry.academicDetails
                    ? [
                        entry.academicDetails.researchCourse,
                        entry.academicDetails.yearLevel,
                        entry.academicDetails.academicTerm,
                      ].join(" · ")
                    : "Academic details not verified"}
                  {entry.isCurrentAcademic ? " · Current" : ""}
                  {entry.correctionRequest ? " · Correction requested" : ""}
                </p>
              </div>
              <button
                className="text-sm font-semibold text-[var(--color-primary)]"
                onClick={() => setSelected(entry.id)}
              >
                Review
              </button>
            </li>
          ))}
        </ul>
        {!query.data.enrollments.length && (
          <p className="mt-4 text-sm text-[var(--color-text-secondary)]">
            No approved students yet.
          </p>
        )}
      </section>
      {student && (
        <AcademicEditor
          key={student.id}
          initial={student.academicDetails || query.data.academicDefaults}
          enrollment={student}
          title={`Academic details · ${student.user.firstName} ${student.user.lastName}`}
          onSave={async (details, makeCurrent) => {
            await apiClient.patch(
              `/api/workflows/${workflowId}/enrollments/${student.id}/academics`,
              { details, makeCurrent },
            );
            await refresh();
          }}
        />
      )}
    </div>
  );
}
