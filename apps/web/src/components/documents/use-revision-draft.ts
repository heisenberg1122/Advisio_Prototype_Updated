import { useEffect, useRef, useState } from "react";
import {
  readOffline,
  writeOffline,
  removeOffline,
  type OfflineDraft,
} from "@/lib/offline/store";
import {
  useOfflineReadOnly,
  useOfflineSession,
} from "@/components/offline/use-offline";

export type RevisionDraftFields = {
  responseText: string;
  pageReference: string;
  versionId: string;
};
type Draft = OfflineDraft & RevisionDraftFields & { baseRevision: number };
export function useRevisionDraft(
  projectId: string,
  sourceKey: string,
  fingerprint: string,
  revision: number,
  initial: RevisionDraftFields,
) {
  const { session, loading } = useOfflineSession();
  const readOnly = useOfflineReadOnly();
  const key = `draft:revision:${projectId}:${sourceKey}`;
  const [fields, setFields] = useState(initial);
  const [ready, setReady] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const wasOffline = useRef(readOnly);
  useEffect(() => {
    if (wasOffline.current && !readOnly) setNeedsReview(true);
    wasOffline.current = readOnly;
  }, [readOnly]);
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    if (loading) return;
    if (!session) {
      setReady(true);
      return;
    }
    void readOffline<Draft>(session, key)
      .then((record) => {
        if (cancelled) return;
        if (record) {
          const draft = record.value;
          setFields({
            responseText: draft.responseText,
            pageReference: draft.pageReference,
            versionId: draft.versionId,
          });
          setNeedsReview(
            Boolean(
              draft.needsReview ||
              draft.requirementFingerprint !== fingerprint ||
              draft.baseRevision !== revision,
            ),
          );
          setStatus("Draft restored from this device · Not submitted");
        }
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setReady(true);
          setFailed(true);
          setStatus(
            "Unable to restore the saved draft. Export your response before leaving.",
          );
        }
      });
    return () => {
      cancelled = true;
      sequence.current++;
    };
  }, [session?.tokenHash, key, fingerprint, revision, loading]);
  const save = async (
    next: RevisionDraftFields,
    review = needsReview || readOnly,
  ) => {
    setFields(next);
    setNeedsReview(review);
    if (!session || !ready) return;
    const current = ++sequence.current;
    setStatus("Saving draft on this device…");
    setFailed(false);
    try {
      await writeOffline<Draft>(session, key, {
        ...next,
        title: "Revision response",
        text: `${next.responseText}\n\nPages/section: ${next.pageReference}\nSubmitted version: ${next.versionId}`,
        updatedAt: Date.now(),
        requirementFingerprint: fingerprint,
        baseRevision: revision,
        needsReview: review,
      });
      if (current === sequence.current)
        setStatus("Saved on this device · Not submitted");
    } catch {
      if (current === sequence.current) {
        setFailed(true);
        setStatus(
          "Draft could not be saved. Export your response before leaving.",
        );
      }
    }
  };
  return {
    fields,
    ready: ready && !loading,
    needsReview,
    status,
    failed,
    canSave: Boolean(session),
    change: (next: RevisionDraftFields) => void save(next),
    reviewed: () => void save(fields, false),
    retry: () => void save(fields),
    clear: async () => {
      if (session) await removeOffline(session, key);
    },
  };
}
