import { useEffect, useId, useState } from "react";
import { Check, Search, UserRound, Users } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/providers/auth-provider";
import "./new-chat-dialog.css";

type Contact = {
  id: string;
  name: string;
  email: string;
  universityId?: string;
  isStudent: boolean;
  role: string;
  program?: { code: string; name: string } | null;
};
type Directory = {
  recipients: Contact[];
  scope: {
    college: { id: string; name: string };
    program: { id: string; code: string; name: string } | null;
    isDean: boolean;
    canMessageStudents: boolean;
    notice: string | null;
  };
  programs: Array<{ id: string; name: string; code: string }>;
  studentCount: number;
  pagination: { page: number; total: number; hasMore: boolean };
};

export function NewChatDialog({
  onClose,
  onCreated,
  addingToChatId,
}: {
  onClose: () => void;
  onCreated: (chatId: string) => Promise<void>;
  addingToChatId?: string;
}) {
  const { user } = useAuth();
  const formId = useId();
  const [category, setCategory] = useState("students");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [programId, setProgramId] = useState("");
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [selected, setSelected] = useState<Record<string, Contact>>({});
  const [allStudents, setAllStudents] = useState(false);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    if (page === 1) setContacts([]);
    void apiClient
      .get<Directory>("/api/chats/recipients", {
        params: { category, query, page, programId: programId || undefined },
        signal: controller.signal,
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setDirectory(data);
        setContacts((old) =>
          page === 1
            ? data.recipients
            : [
                ...old,
                ...data.recipients.filter(
                  (c) => !old.some((o) => o.id === c.id),
                ),
              ],
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e.message || "Contacts could not be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    category,
    query,
    page,
    programId,
    retry,
    user?.id,
    user?.college?.id,
    user?.program?.id,
  ]);
  const count = allStudents
    ? Math.max(0, (directory?.studentCount || 0) - excludedIds.length)
    : Object.keys(selected).length;
  const group = count > 1;
  const audience =
    directory?.scope.isDean && !directory.scope.program
      ? "my college"
      : "my program";
  const clearSelection = () => {
    setSelected({});
    setAllStudents(false);
    setExcludedIds([]);
  };
  const toggle = (contact: Contact) => {
    setError("");
    if (allStudents) {
      setExcludedIds((old) =>
        old.includes(contact.id)
          ? old.filter((id) => id !== contact.id)
          : [...old, contact.id],
      );
      return;
    }
    setSelected((old) => {
      const next = { ...old };
      if (next[contact.id]) delete next[contact.id];
      else next[contact.id] = contact;
      return next;
    });
  };
  return (
    <Modal
      isOpen
      title={addingToChatId ? "Add people" : "New message"}
      subtitle={
        addingToChatId
          ? "Choose people to invite to this group."
          : "Choose one person for a private chat, or several people for a group."
      }
      maxWidth="xl"
      className="new-chat-dialog"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="nc-footer">
          <span aria-live="polite">
            {count} {count === 1 ? "person" : "people"} selected
          </span>
          <button
            type="submit"
            form={formId}
            disabled={!count || saving || loading || Boolean(error)}
            className="nc-primary"
          >
            {group ? (
              <Users size={18} aria-hidden="true" />
            ) : (
              <UserRound size={18} aria-hidden="true" />
            )}
            {saving
              ? "Please wait…"
              : addingToChatId
                ? "Add people"
                : group
                  ? "Create group"
                  : "Start chat"}
          </button>
        </div>
      }
    >
      <form
        id={formId}
        className="nc-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!count || saving || loading) return;
          setSaving(true);
          setError("");
          try {
            const body = {
              ...(allStudents
                ? { audience: "students", excludeIds: excludedIds }
                : { participantIds: Object.keys(selected) }),
              programId: programId || undefined,
              title,
              description,
            };
            const result = await apiClient.post<{ chat: { id: string } }>(
              addingToChatId
                ? `/api/chats/${addingToChatId}/participants`
                : "/api/chats",
              body,
            );
            await onCreated(result.chat.id);
          } catch (e: any) {
            setError(
              e.message ||
                "The chat could not be started. Your selection is saved here.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        {directory && (
          <div className="nc-scope">
            <strong>{directory.scope.college.name}</strong>
            <span>
              {directory.scope.program?.name ||
                (directory.scope.isDean
                  ? "All programs in this college"
                  : "Program not assigned")}
            </span>
          </div>
        )}
        {directory?.scope.notice && (
          <p className="nc-notice">{directory.scope.notice}</p>
        )}
        <div className="nc-filters">
          <label>
            Contacts
            <select
              disabled={saving}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
                if (allStudents) clearSelection();
              }}
            >
              <option value="students">Students in {audience}</option>
              <option value="eligible">All contacts</option>
              <option value="faculty">Faculty</option>
              <option value="advisers">Advisers</option>
              <option value="professors">Professors</option>
              <option value="panelists">Panelists</option>
            </select>
          </label>
          {directory?.scope.isDean && (
            <label>
              Student program
              <select
                disabled={saving}
                value={programId}
                onChange={(e) => {
                  setProgramId(e.target.value);
                  setPage(1);
                  clearSelection();
                }}
              >
                <option value="">All programs</option>
                {directory.programs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label className="nc-search">
          <Search size={18} aria-hidden="true" />
          <input
            aria-label="Search contacts"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, student ID, or email"
            disabled={saving}
          />
        </label>
        {category === "students" && directory?.scope.canMessageStudents && (
          <button
            type="button"
            className="nc-select-all"
            disabled={saving || loading || !directory.studentCount}
            onClick={() => {
              setAllStudents(true);
              setExcludedIds([]);
              setSelected({});
            }}
          >
            Select all {directory.studentCount} students in {audience}
          </button>
        )}
        {count > 0 && (
          <div className="nc-selection">
            <span>
              {allStudents
                ? `All students in ${audience}${excludedIds.length ? `, except ${excludedIds.length}` : ""}`
                : Object.values(selected)
                    .slice(0, 3)
                    .map((c) => c.name)
                    .join(", ")}
              {!allStudents && count > 3 ? ` +${count - 3} more` : ""}
            </span>
            <button type="button" disabled={saving} onClick={clearSelection}>
              Clear selection
            </button>
          </div>
        )}
        <div
          className="nc-contacts"
          aria-label="Available contacts"
          aria-busy={loading}
        >
          {contacts.map((contact) => {
            const checked = allStudents
              ? !excludedIds.includes(contact.id)
              : Boolean(selected[contact.id]);
            return (
              <label
                key={contact.id}
                className="nc-contact"
                data-selected={checked}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={saving}
                  onChange={() => toggle(contact)}
                />
                <span className="nc-avatar" aria-hidden="true">
                  {contact.name
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((n) => n[0])
                    .join("")}
                </span>
                <span className="nc-person">
                  <strong>{contact.name}</strong>
                  <span>
                    {contact.isStudent
                      ? ["Student", contact.program?.code, contact.universityId]
                          .filter(Boolean)
                          .join(" · ")
                      : contact.role}
                  </span>
                </span>
                {checked && <Check size={18} aria-hidden="true" />}
              </label>
            );
          })}
          {loading && <p role="status">Loading contacts…</p>}
          {!loading && !contacts.length && !error && (
            <p>No matching contacts. Try another name or filter.</p>
          )}
        </div>
        {directory && (
          <div className="nc-pagination">
            <span>
              Showing {contacts.length} of {directory.pagination.total} contacts
            </span>
            {directory.pagination.hasMore && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Load more contacts
              </button>
            )}
          </div>
        )}
        {!addingToChatId && count > 0 && (
          <p className="nc-privacy">
            {group
              ? "All group members can see the conversation and participant names. Recipients receive a group invitation."
              : "This is a private conversation between you and the selected person."}
          </p>
        )}
        {!addingToChatId && group && (
          <details className="nc-group-options">
            <summary>Group name and description (optional)</summary>
            <label>
              Group name
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="Participant names will be used if left blank"
                disabled={saving}
              />
            </label>
            <label>
              Description
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
                rows={2}
                disabled={saving}
              />
            </label>
          </details>
        )}
        {error && (
          <div role="alert" className="nc-error">
            {error}
            <button
              type="button"
              onClick={() => {
                setError("");
                setRetry((r) => r + 1);
              }}
            >
              Refresh contacts
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}
