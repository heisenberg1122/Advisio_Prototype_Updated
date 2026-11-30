import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/providers/auth-provider";
import { useOfflineReadOnly } from "@/components/offline/use-offline";
import { exportText } from "@/lib/offline/files";
import { SubmissionDocumentPreview } from "@/components/professor/SubmissionDocumentPreview";
import { useRevisionDraft } from "./use-revision-draft";
import "./revision-checklist.css";

type Version = {
  id: string;
  versionNumber: number;
  fileName: string;
  mimeType: string;
  document: { title: string };
};
type Response = {
  id: string;
  revision: number;
  responseText: string;
  pageReference: string;
  status: string;
  versionId: string;
  version: Version;
  reviewerNote?: string | null;
  events: Array<{
    id: string;
    action: string;
    createdAt: string;
    snapshot: {
      responseText?: string;
      pageReference?: string;
      versionId?: string;
      reviewerNote?: string;
    };
  }>;
};
export type RevisionItem = {
  key: string;
  fingerprint: string;
  text: string;
  label: string;
  location: string;
  sourceVersionNumber: number | null;
  sourceVersionId: string | null;
  releasedAt: string;
  status: string;
  canRespond: boolean;
  canReview: boolean;
  outdated: boolean;
  reviewAccessMessage?: string | null;
  eligibleVersions: Version[];
  response: Response | null;
};
type Result = {
  items: RevisionItem[];
  summary: { total: number; addressed: number; accepted: number };
};
const labels: Record<string, string> = {
  NEEDS_CHANGES: "Needs changes",
  READY_FOR_REVIEW: "Ready for review",
  ACCEPTED: "Accepted",
  RESPONDED: "Response submitted",
};

export function RevisionChecklist({
  projectId,
  documentId,
  taskId,
}: {
  projectId: string;
  documentId?: string;
  taskId?: string;
}) {
  const { user } = useAuth();
  const readOnly = useOfflineReadOnly();
  const queries = useQueryClient();
  const params = new URLSearchParams();
  if (documentId) params.set("documentId", documentId);
  if (taskId) params.set("taskId", taskId);
  const path = `/api/research/${projectId}/revisions${params.size ? `?${params}` : ""}`;
  const key = [
    "revision-checklist",
    user?.id,
    user?.college?.id,
    projectId,
    documentId,
    taskId,
  ];
  const { data, error, isPending, isFetching, refetch } = useQuery({
    queryKey: key,
    queryFn: () => apiClient.get<Result>(path),
    enabled: Boolean(projectId && user),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const [message, setMessage] = useState("");
  const refresh = async () => {
    await queries.invalidateQueries({ queryKey: ["revision-checklist"] });
  };
  return (
    <section className="revision-checklist" aria-label="Revision checklist">
      <div className="revision-heading">
        <div>
          <h2>Revision checklist</h2>
          <p>Track requested changes and faculty review.</p>
        </div>
        <button
          type="button"
          disabled={isFetching || readOnly}
          onClick={() => void refetch()}
        >
          Refresh checklist
        </button>
      </div>
      <details className="revision-help">
        <summary>How revisions work</summary>
        <p className="revision-explanation">
          Submit the revised manuscript through its task, then explain each
          change and link the submitted version here. Faculty can accept the
          change or request more work. Official approval and defense clearance
          follow the existing faculty process.
        </p>
      </details>
      {readOnly && (
        <p role="status" className="revision-notice">
          Saved checklist · You can prepare drafts offline. Reconnect, refresh,
          and review before sending.
        </p>
      )}
      {message && (
        <p role="status" className="revision-notice">
          {message}
        </p>
      )}
      {error && (
        <p role="alert">
          {error.message || "Unable to load the revision checklist."}{" "}
          <button type="button" onClick={() => void refetch()}>
            Retry loading checklist
          </button>
        </p>
      )}
      {isPending && <p role="status">Loading revision checklist…</p>}
      {data && (
        <>
          <p className="revision-summary" role="status">
            {data.summary.addressed}/{data.summary.total} addressed ·{" "}
            {data.summary.accepted} accepted
          </p>
          {!data.items.length && (
            <p>
              No released revision requests for this requirement or document.
            </p>
          )}
          <ol className="revision-items">
            {data.items.map((item) => (
              <RevisionCard
                key={`${user?.id}:${user?.college?.id}:${projectId}:${item.key}`}
                projectId={projectId}
                item={item}
                readOnly={readOnly}
                onSaved={async (text) => {
                  setMessage(text);
                  await refresh();
                }}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function RevisionCard({
  projectId,
  item,
  readOnly,
  onSaved,
}: {
  projectId: string;
  item: RevisionItem;
  readOnly: boolean;
  onSaved: (text: string) => Promise<void>;
}) {
  const [preview, setPreview] = useState(false);
  const accepted = item.status === "ACCEPTED";
  const content = (
    <>
      {!accepted && (
        <>
          <div className="revision-heading">
            <h3>
              {item.label}
              {item.sourceVersionNumber
                ? ` · Reviewed v${item.sourceVersionNumber}`
                : ""}
            </h3>
            <span className="revision-status">
              {labels[item.status] || item.status}
            </span>
          </div>
          {item.location && <p className="revision-meta">{item.location}</p>}
          <p className="revision-source">{item.text}</p>
        </>
      )}
      {accepted && (
        <p className="revision-meta revision-reviewed-version">
          {item.label}
          {item.sourceVersionNumber
            ? ` · Reviewed v${item.sourceVersionNumber}`
            : ""}
        </p>
      )}
      {item.outdated && (
        <p role="status" className="revision-notice">
          The released feedback changed. Review it and submit an updated
          response.
        </p>
      )}
      {item.response && (
        <div className="revision-response">
          <h4>Researcher response</h4>
          <p className="revision-source">{item.response.responseText}</p>
          <p>Pages or section: {item.response.pageReference}</p>
          <button
            type="button"
            onClick={() => setPreview(!preview)}
            aria-expanded={preview}
          >
            {preview
              ? "Hide revised manuscript"
              : `Preview revised manuscript v${item.response.version.versionNumber}`}
          </button>
          {preview && (
            <div className="revision-preview">
              <SubmissionDocumentPreview
                versions={[item.response.version]}
                initialVersionId={item.response.versionId}
                title="Revised manuscript"
              />
            </div>
          )}
          {item.response.reviewerNote && (
            <p className="revision-source">
              <strong>Faculty response: </strong>
              {item.response.reviewerNote}
            </p>
          )}
          <details>
            <summary>Response history ({item.response.events.length})</summary>
            <ol className="revision-history">
              {item.response.events.map((event) => (
                <li key={event.id}>
                  <strong>{labels[event.action] || event.action}</strong> ·{" "}
                  {new Date(event.createdAt).toLocaleString("en-PH", {
                    timeZone: "Asia/Manila",
                  })}
                  {event.snapshot.responseText && (
                    <p className="revision-source">
                      {event.snapshot.responseText}
                      <br />
                      Pages or section: {event.snapshot.pageReference}
                    </p>
                  )}
                  {event.snapshot.reviewerNote && (
                    <p className="revision-source">
                      {event.snapshot.reviewerNote}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </details>
        </div>
      )}
      {item.canRespond && item.status !== "ACCEPTED" && (
        <ResponseEditor
          key={`${item.fingerprint}:${item.response?.revision || 0}`}
          projectId={projectId}
          item={item}
          readOnly={readOnly}
          onSaved={onSaved}
        />
      )}
      {item.canReview &&
        item.response &&
        item.status === "READY_FOR_REVIEW" && (
          <DecisionEditor
            projectId={projectId}
            item={item}
            readOnly={readOnly}
            onSaved={onSaved}
          />
        )}
      {!item.canRespond && !item.canReview && (
        <p className="revision-meta">
          {item.reviewAccessMessage ||
            "The responsible reviewer confirms this change."}
        </p>
      )}
    </>
  );
  return (
    <li className="revision-item" data-status={item.status}>
      {accepted ? (
        <details className="revision-accepted">
          <summary className="revision-accepted-summary">
            <ChevronRight
              className="revision-disclosure"
              size={18}
              aria-hidden="true"
            />
            <span className="revision-accepted-title">{item.text}</span>
            <span className="revision-status">Accepted</span>
            <span className="revision-meta revision-accepted-meta">
              {item.response
                ? `Revised manuscript v${item.response.version.versionNumber}`
                : item.label}
              {item.location ? ` · ${item.location}` : ""}
            </span>
          </summary>
          {content}
        </details>
      ) : (
        content
      )}
    </li>
  );
}

function ResponseEditor({
  projectId,
  item,
  readOnly,
  onSaved,
}: {
  projectId: string;
  item: RevisionItem;
  readOnly: boolean;
  onSaved: (text: string) => Promise<void>;
}) {
  const id = useId();
  const draft = useRevisionDraft(
    projectId,
    item.key,
    item.fingerprint,
    item.response?.revision || 0,
    {
      responseText: item.response?.responseText || "",
      pageReference: item.response?.pageReference || "",
      versionId: item.response?.versionId || "",
    },
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const fields = draft.fields;
  const validVersion = item.eligibleVersions.some(
    (v) => v.id === fields.versionId,
  );
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || readOnly || draft.needsReview || !confirmed || !validVersion)
      return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(`/api/research/${projectId}/revisions/responses`, {
        sourceKey: item.key,
        sourceFingerprint: item.fingerprint,
        expectedRevision: item.response?.revision || 0,
        ...fields,
      });
      let cleanupFailed = false;
      try {
        await draft.clear();
      } catch {
        cleanupFailed = true;
      }
      await onSaved(
        cleanupFailed
          ? "Response submitted. The local draft could not be removed; review it before reusing it."
          : "Response submitted for faculty review.",
      );
    } catch (reason: any) {
      setError(
        reason.message ||
          "Response could not be submitted. Your draft is still here.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="revision-form" onSubmit={submit}>
      <fieldset disabled={busy || !draft.ready}>
        <legend>
          {item.response ? "Update your response" : "Prepare your response"}
        </legend>
        <label htmlFor={`${id}-text`}>What did you change?</label>
        <textarea
          id={`${id}-text`}
          value={fields.responseText}
          maxLength={2000}
          required
          rows={3}
          onChange={(e) => {
            draft.change({ ...fields, responseText: e.target.value });
            setConfirmed(false);
          }}
        />
        <label htmlFor={`${id}-page`}>
          Pages or section in the revised manuscript
        </label>
        <input
          id={`${id}-page`}
          value={fields.pageReference}
          maxLength={120}
          required
          placeholder="For example: pages 12–14, Research methodology"
          onChange={(e) => {
            draft.change({ ...fields, pageReference: e.target.value });
            setConfirmed(false);
          }}
        />
        <label htmlFor={`${id}-version`}>Revised submitted version</label>
        <select
          id={`${id}-version`}
          value={fields.versionId}
          required
          onChange={(e) => {
            draft.change({ ...fields, versionId: e.target.value });
            setConfirmed(false);
          }}
        >
          <option value="">Select a submitted revision</option>
          {fields.versionId && !validVersion && (
            <option value={fields.versionId}>
              Previously selected version · Select an eligible revision
            </option>
          )}
          {item.eligibleVersions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.document.title} · v{v.versionNumber} · {v.fileName}
            </option>
          ))}
        </select>
        {!item.eligibleVersions.length && (
          <p>
            Submit a revised version through Tasks before sending this response.
            Your draft can be prepared now.
          </p>
        )}
        {draft.status && (
          <p role={draft.failed ? "alert" : "status"}>{draft.status}</p>
        )}
        {!draft.canSave && (
          <p>
            Enable offline saving from the top bar to keep this draft on this
            device.
          </p>
        )}
        <div className="revision-actions">
          <button
            type="button"
            onClick={() =>
              exportText(
                "Revision response",
                `${item.text}\n\n${fields.responseText}\n\nPages/section: ${fields.pageReference}\nVersion: ${fields.versionId}`,
              )
            }
          >
            Export response draft
          </button>
          {draft.failed && (
            <button type="button" onClick={draft.retry}>
              Retry saving draft
            </button>
          )}
        </div>
        {draft.needsReview && (
          <p className="revision-notice">
            Review the latest feedback, response status, and submitted version
            before sending.{" "}
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  draft.reviewed();
                  setConfirmed(false);
                }}
              >
                I’ve reviewed the current feedback
              </button>
            )}
          </p>
        )}
        <label className="revision-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={readOnly || draft.needsReview}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          I checked this response and the selected revised manuscript.
        </label>
        {error && <p role="alert">{error}</p>}
        <button
          className="revision-primary"
          type="submit"
          disabled={
            busy ||
            readOnly ||
            draft.needsReview ||
            !confirmed ||
            !validVersion ||
            !fields.responseText.trim() ||
            !fields.pageReference.trim()
          }
        >
          {busy ? "Sending response…" : "Send response for review"}
        </button>
      </fieldset>
    </form>
  );
}

function DecisionEditor({
  projectId,
  item,
  readOnly,
  onSaved,
}: {
  projectId: string;
  item: RevisionItem;
  readOnly: boolean;
  onSaved: (text: string) => Promise<void>;
}) {
  const id = useId();
  const [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const decide = async (status: "ACCEPTED" | "NEEDS_CHANGES") => {
    if (busy || readOnly || (status === "NEEDS_CHANGES" && !note.trim()))
      return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(`/api/research/${projectId}/revisions/decisions`, {
        sourceKey: item.key,
        sourceFingerprint: item.fingerprint,
        expectedRevision: item.response!.revision,
        status,
        reviewerNote: note,
      });
      await onSaved(
        status === "ACCEPTED"
          ? "Revision item accepted. Official manuscript approval is unchanged."
          : "Response returned with requested changes.",
      );
    } catch (reason: any) {
      setError(reason.message || "Unable to record this decision.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="revision-form">
      <label htmlFor={`${id}-review`}>
        Faculty response <span>(required when requesting more changes)</span>
      </label>
      <textarea
        id={`${id}-review`}
        maxLength={2000}
        rows={3}
        value={note}
        disabled={busy || readOnly}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      <div className="revision-actions">
        <button
          type="button"
          className="revision-primary"
          disabled={busy || readOnly}
          onClick={() => void decide("ACCEPTED")}
        >
          Accept this change
        </button>
        <button
          type="button"
          disabled={busy || readOnly || !note.trim()}
          onClick={() => void decide("NEEDS_CHANGES")}
        >
          Request more changes
        </button>
      </div>
    </div>
  );
}
