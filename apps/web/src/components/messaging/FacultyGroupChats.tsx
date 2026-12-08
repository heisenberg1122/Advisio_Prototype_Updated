"use client";

import React, {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Inbox,
  MessageSquarePlus,
  MessageSquareText,
  Search,
  Send,
  ShieldCheck,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import { apiClient } from "@/lib/api-client";
import { realtimeClient } from "@/lib/realtime/sse-client";
import { Skeleton } from "@/components/ui/Skeleton";
import { useAuth } from "@/providers/auth-provider";
import { getAcademicIdentity } from "@/lib/academic-identity";
import { Link, useLocation } from "react-router-dom";
import "./group-chats.css";
import { NewChatDialog } from "./NewChatDialog";

type ParticipantStatus = "pending" | "accepted" | "declined" | "removed";

interface Participant {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  roles: string[];
  status: ParticipantStatus;
  isAdmin: boolean;
}

interface Chat {
  kind?: "DIRECT" | "GROUP";
  lastMessage?: string;
  id: string;
  title: string;
  description: string;
  adviserName: string;
  isFacultyOnly: boolean;
  isAdmin: boolean;
  membershipStatus: ParticipantStatus;
  unreadCount: number;
  lastMessageAt?: string;
  createdAt: string;
  participants: Participant[];
}

interface Invitation {
  id: string;
  groupChatId: string;
  status: "pending" | "accepted" | "declined";
  invitedAt: string;
}

interface ChatMessage {
  id: string;
  groupChatId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  message: string;
  createdAt: string;
}

interface ChatPayload {
  chats: Chat[];
  invitations: Invitation[];
  messages: ChatMessage[];
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function MessagingSkeleton() {
  return (
    <section
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="grid min-h-[720px] w-full overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs dark:border-slate-800 dark:bg-[#0c1420] lg:h-[calc(100vh-124px)] lg:grid-cols-[330px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]"
    >
      <span className="sr-only">Loading conversations</span>
      <aside className="border-b border-slate-200/80 p-4 dark:border-slate-800 sm:p-5 lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-1.5">
            <Skeleton className="h-2.5 w-16" />
            <Skeleton className="h-5 w-32" />
          </div>
          <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
        </div>
        <Skeleton className="mt-4 h-9 w-full rounded-xl" />
        <div className="mt-5 space-y-2">
          <Skeleton className="mb-2 h-3 w-20" />
          {Array.from({ length: 5 }).map((_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-xl p-2.5"
            >
              <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton
                  className={index % 2 ? "h-3.5 w-3/4" : "h-3.5 w-2/3"}
                />
                <Skeleton className="h-2.5 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      </aside>
      <main className="hidden min-h-0 flex-col bg-white dark:bg-[#0c1420] lg:flex">
        <div className="border-b border-slate-200/80 p-4 dark:border-slate-800 sm:px-6">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="mt-1.5 h-3 w-64 max-w-full" />
        </div>
        <div className="min-h-0 flex-1 space-y-4 p-6">
          <Skeleton className="h-16 w-2/3 rounded-2xl" />
          <Skeleton className="ml-auto h-20 w-3/5 rounded-2xl bg-[var(--color-primary)]/15" />
          <Skeleton className="h-16 w-1/2 rounded-2xl" />
        </div>
        <div className="border-t border-slate-200/80 p-4 dark:border-slate-800 sm:px-6">
          <Skeleton className="h-10 w-full rounded-xl" />
        </div>
      </main>
    </section>
  );
}

function formatMessageTime(dateString: string) {
  try {
    const date = new Date(dateString);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    if (isToday) {
      return date.toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      });
    }
    return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} · ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  } catch {
    return "";
  }
}

type MyGroupChat = {
  researchId: string;
  name: string;
  chatId: string | null;
  canStart: boolean;
  groupmates: string[];
  adviserName: string | null;
};

export function FacultyGroupChats({
  triggerToast,
}: {
  triggerToast?: (message: string) => void;
}) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const canCreate =
    !pathname.startsWith("/student/") &&
    Boolean(
      user?.roles.some((role) =>
        ["ADVISER", "RESEARCH_COORDINATOR", "PANELIST", "DEAN"].includes(role),
      ),
    );
  const [payload, setPayload] = useState<ChatPayload>({
    chats: [],
    invitations: [],
    messages: [],
  });
  const [myGroups, setMyGroups] = useState<MyGroupChat[]>([]);
  const [startingGroupChat, setStartingGroupChat] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [addingToChatId, setAddingToChatId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [showAllMembers, setShowAllMembers] = useState(false);

  const messageEndRef = useRef<HTMLDivElement>(null);
  const contextKey = `${user?.id}:${user?.college?.id}:${user?.program?.id}`;
  const contextRef = useRef(contextKey);
  contextRef.current = contextKey;
  const [payloadContext, setPayloadContext] = useState(contextKey);

  useEffect(() => {
    setIsComposerOpen(false);
    setAddingToChatId(null);
    setActiveChatId(null);
    setMessage("");
    setPayload({ chats: [], invitations: [], messages: [] });
  }, [user?.id, user?.college?.id, user?.program?.id]);

  const toast = useCallback(
    (value: string) => triggerToast?.(value),
    [triggerToast],
  );
  const loadChats = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const data = await apiClient.get<ChatPayload>("/api/chats");
        if (contextRef.current !== contextKey) return;
        setPayload(data);
        setPayloadContext(contextKey);
        if (!canCreate) {
          const groups = await apiClient
            .get<{ groups: MyGroupChat[] }>("/api/chats/my-group")
            .catch(() => ({ groups: [] }));
          if (contextRef.current === contextKey)
            setMyGroups(groups.groups || []);
        }
        if (contextRef.current !== contextKey) return;
        setError("");
        setActiveChatId((current) =>
          current &&
          data.chats.some(
            (chat) =>
              chat.id === current && chat.membershipStatus === "accepted",
          )
            ? current
            : null,
        );
      } catch (requestError: any) {
        if (contextRef.current === contextKey)
          setError(requestError.message || "Unable to load conversations.");
      } finally {
        if (!quiet && contextRef.current === contextKey) setLoading(false);
      }
    },
    [canCreate, contextKey],
  );

  useEffect(() => {
    void loadChats();
    const interval = window.setInterval(() => void loadChats(true), 10000);
    const unsubscribeMessage = realtimeClient.on(
      "chat:message",
      () => void loadChats(true),
    );
    const unsubscribeInvite = realtimeClient.on(
      "chat:invitation",
      () => void loadChats(true),
    );
    const unsubscribeUpdate = realtimeClient.on(
      "chat:updated",
      () => void loadChats(true),
    );
    return () => {
      window.clearInterval(interval);
      unsubscribeMessage();
      unsubscribeInvite();
      unsubscribeUpdate();
    };
  }, [loadChats]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }, [activeChatId, payload.messages.length]);
  useEffect(() => setShowAllMembers(false), [activeChatId]);

  const acceptedChats = useMemo(
    () => payload.chats.filter((chat) => chat.membershipStatus === "accepted"),
    [payload.chats],
  );
  const pendingInvitations = payload.invitations.filter(
    (invitation) => invitation.status === "pending",
  );
  const activeChat =
    acceptedChats.find((chat) => chat.id === activeChatId) || null;
  const activeMessages = payload.messages.filter(
    (item) => item.groupChatId === activeChatId,
  );
  const respondToInvitation = async (
    invitation: Invitation,
    status: "accepted" | "declined",
  ) => {
    try {
      await apiClient.patch(`/api/chats/invitations/${invitation.id}`, {
        status,
      });
      await loadChats(true);
      if (status === "accepted") setActiveChatId(invitation.groupChatId);
      toast(
        status === "accepted" ? "Invitation accepted." : "Invitation declined.",
      );
    } catch (requestError: any) {
      setError(requestError.message || "Unable to update the invitation.");
    }
  };

  const startGroupChat = async (researchId: string) => {
    setStartingGroupChat(true);
    try {
      const created = await apiClient.post<{ chat: { id: string } }>(
        "/api/chats/my-group",
        { researchId },
      );
      await loadChats(true);
      toast("Group chat started.");
      if (created?.chat?.id) void openConversation(created.chat.id);
    } catch (requestError: any) {
      toast(requestError?.message || "Unable to start the group chat.");
      await loadChats(true);
    } finally {
      setStartingGroupChat(false);
    }
  };

  const openConversation = async (chatId: string) => {
    setActiveChatId(chatId);
    try {
      await apiClient.post(`/api/chats/${chatId}/read`);
      setPayload((current) => ({
        ...current,
        chats: current.chats.map((chat) =>
          chat.id === chatId ? { ...chat, unreadCount: 0 } : chat,
        ),
      }));
    } catch {
      // The next refresh reconciles read state if this request races with a membership update.
    }
  };

  const sendMessage = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeChatId || !message.trim() || saving) return;
    setSaving(true);
    try {
      await apiClient.post(`/api/chats/${activeChatId}/messages`, { message });
      setMessage("");
      await loadChats(true);
    } catch (requestError: any) {
      setError(requestError.message || "Unable to send the message.");
    } finally {
      setSaving(false);
    }
  };

  const removeParticipant = async (participant: Participant) => {
    if (
      !activeChat ||
      !window.confirm(`Remove ${participant.name} from this conversation?`)
    )
      return;
    try {
      await apiClient.delete(
        `/api/chats/${activeChat.id}/participants/${participant.id}`,
      );
      await loadChats(true);
      toast(`${participant.name} was removed.`);
    } catch (requestError: any) {
      setError(requestError.message || "Unable to remove this member.");
    }
  };

  if (loading || payloadContext !== contextKey) return <MessagingSkeleton />;

  const seal = getAcademicIdentity({
    college: user?.college as any,
    program: user?.program as any,
  })?.logoSrc;
  const unreadTotal = acceptedChats.reduce(
    (sum, chat) => sum + (chat.unreadCount || 0),
    0,
  );
  const bandStatus = acceptedChats.length
    ? `${acceptedChats.length} ${acceptedChats.length === 1 ? "conversation" : "conversations"}${unreadTotal ? ` · ${unreadTotal} unread` : ""}`
    : pendingInvitations.length
      ? `${pendingInvitations.length} ${pendingInvitations.length === 1 ? "invitation" : "invitations"} waiting`
      : "No conversations yet";

  const groupOffer = myGroups.find((group) => group.canStart) || null;
  const offerCard = groupOffer && (
    <div className="gc-offer">
      <span className="gc-offer-people" aria-hidden="true">
        {[
          ...groupOffer.groupmates,
          ...(groupOffer.adviserName ? [groupOffer.adviserName] : []),
        ]
          .slice(0, 4)
          .map((name, index) => (
            <span
              key={`${name}-${index}`}
              data-adviser={
                groupOffer.adviserName === name &&
                index >= groupOffer.groupmates.length
              }
            >
              {initials(name)}
            </span>
          ))}
      </span>
      <span className="gc-offer-text">
        <strong>{groupOffer.name} has no chat yet</strong>
        <span>
          {groupOffer.groupmates.length
            ? `Start one for your ${groupOffer.groupmates.length} ${groupOffer.groupmates.length === 1 ? "groupmate" : "groupmates"}.`
            : "Start one for your group."}
          {groupOffer.adviserName
            ? ` Your adviser, ${groupOffer.adviserName}, gets an invitation.`
            : ""}
        </span>
      </span>
      <button
        type="button"
        className="gc-offer-btn"
        disabled={startingGroupChat}
        onClick={() => void startGroupChat(groupOffer.researchId)}
      >
        <MessageSquareText className="h-4 w-4" aria-hidden="true" />
        {startingGroupChat ? "Starting…" : "Start group chat"}
      </button>
    </div>
  );
  const researcherEmpty =
    !canCreate && !acceptedChats.length && !pendingInvitations.length;

  return (
    <section className="gc-card animate-fade-in" aria-labelledby="gc-title">
      {isComposerOpen && (
        <NewChatDialog
          key={`${user?.id}:${user?.college?.id}:${user?.program?.id}`}
          addingToChatId={addingToChatId || undefined}
          onClose={() => {
            setIsComposerOpen(false);
            setAddingToChatId(null);
          }}
          onCreated={async (id) => {
            await loadChats(true);
            setIsComposerOpen(false);
            setAddingToChatId(null);
            await openConversation(id);
            toast("Conversation ready.");
          }}
        />
      )}
      <header className="gc-band">
        {seal && (
          <img
            className="gc-seal"
            src={seal}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
        )}
        <div>
          <p>
            <strong id="gc-title">Messages</strong> · Conversations with your{" "}
            {canCreate
              ? "students and colleagues"
              : "research team and faculty"}
          </p>
          <h1>{bandStatus}</h1>
        </div>
      </header>
      {researcherEmpty ? (
        <div className="gc-empty">
          {offerCard || (
            <div className="gc-empty-lead">
              <span className="gc-empty-icon" aria-hidden="true">
                <MessageSquareText className="h-5 w-5" />
              </span>
              <span>
              <strong>Your messages will appear here</strong>
                <span>
                  {myGroups.some((group) => group.chatId)
                    ? "Your group already has a chat. Ask a groupmate or your adviser to add you."
                  : "Your faculty can send you private messages or invite you to a group here. You can reply as soon as a private chat arrives."}
                </span>
              </span>
            </div>
          )}
          <p className="gc-empty-sub">Or, for something formal</p>
          <div className="gc-empty-links">
            <Link to="/student/inbox">
              <i className="ti ti-mail" aria-hidden="true" /> Write to your
              adviser in Inbox
            </Link>
            <Link to="/student/dashboard?tab=consultations">
              <i className="ti ti-calendar-plus" aria-hidden="true" /> Book a
              consultation
            </Link>
          </div>
        </div>
      ) : (
        <div className="gc-body grid min-h-[620px] w-full bg-white dark:bg-[#0c1420] lg:h-[calc(100vh-232px)] lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)]">
          {/* LEFT PANEL: CONVERSATIONS SIDEBAR */}
          <aside
            className={`relative min-h-0 flex-col border-b border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-[#0e1726] sm:p-5 lg:border-b-0 lg:border-r ${activeChatId ? "hidden lg:flex" : "flex"}`}
          >
            <h2 className="sr-only">Conversations</h2>
            {!canCreate && offerCard && (
              <div className="gc-offer-side">{offerCard}</div>
            )}

            {canCreate && (
              <div className="relative mb-4">
                <button
                  type="button"
                  onClick={() => {
                    setAddingToChatId(null);
                    setIsComposerOpen(true);
                  }}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-3.5 text-base font-semibold text-[var(--college-on-primary)] shadow-xs transition hover:bg-[var(--color-primary-dark)] active:scale-[0.99] dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  <span>New message</span>
                </button>
              </div>
            )}

            {error && (
              <div className="mb-3.5 rounded-xl border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
                {error}
                <button
                  type="button"
                  onClick={() => setError("")}
                  className="float-right text-rose-500 hover:text-rose-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5">
              {/* INVITATIONS */}
              {pendingInvitations.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between px-1">
                    <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#58647A] dark:text-slate-400">
                      <Inbox className="h-3.5 w-3.5 text-amber-500" />
                      Invitations
                    </span>
                    {pendingInvitations.length > 0 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                        {pendingInvitations.length}
                      </span>
                    )}
                  </div>
                  {pendingInvitations.map((invitation) => {
                    const chat = payload.chats.find(
                      (item) => item.id === invitation.groupChatId,
                    );
                    return (
                      <article
                        key={invitation.id}
                        className="mb-2 rounded-xl border border-amber-200/70 bg-amber-50/40 p-3 transition-all dark:border-amber-500/20 dark:bg-amber-500/5"
                      >
                        <p className="truncate text-sm font-bold text-[var(--color-text-primary)]">
                          {chat?.title || "Group invitation"}
                        </p>
                        <p className="mt-0.5 text-base text-[var(--color-text-secondary)]">
                          Invited by {chat?.adviserName || "Faculty member"}
                        </p>
                        <div className="mt-2.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              respondToInvitation(invitation, "accepted")
                            }
                            className="flex-1 rounded-lg bg-[var(--color-primary)] py-1.5 text-sm font-semibold text-[var(--college-on-primary)] shadow-2xs transition-colors hover:bg-[var(--color-primary-dark)] dark:bg-sky-400 dark:text-slate-950"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              respondToInvitation(invitation, "declined")
                            }
                            className="flex-1 rounded-lg border border-slate-200 py-1.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            Decline
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {/* ACTIVE CHATS */}
              <div>
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#58647A] dark:text-slate-400">
                    Chats
                  </span>
                  {acceptedChats.length > 0 && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {acceptedChats.length}
                    </span>
                  )}
                </div>
                <div className="space-y-1">
                  {acceptedChats.map((chat) => {
                    const isSelected = activeChatId === chat.id;
                    const memberCount = chat.participants.filter(
                      (item) => item.status === "accepted",
                    ).length;
                    return (
                      <button
                        key={chat.id}
                        type="button"
                        onClick={() => openConversation(chat.id)}
                        className={`group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                          isSelected
                            ? "bg-[#EAF3F7] text-[var(--color-text-primary)] shadow-2xs dark:bg-sky-400/10 dark:text-white"
                            : "text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-white/[0.04]"
                        }`}
                      >
                        {isSelected && (
                          <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-[var(--color-primary)] dark:bg-sky-400" />
                        )}
                        <span
                          className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold transition-colors ${
                            isSelected
                              ? "bg-[var(--color-primary)] text-[var(--college-on-primary)] dark:bg-sky-400 dark:text-slate-950"
                              : "bg-[#58647A]/15 text-[var(--color-text-primary)] dark:bg-white/10 dark:text-sky-300 group-hover:bg-[var(--color-primary)]/20"
                          }`}
                        >
                          {initials(chat.title)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold leading-tight text-slate-900 dark:text-slate-100">
                            {chat.title}
                          </span>
                          <span className="mt-0.5 block truncate text-sm text-[var(--color-text-secondary)]">
                            {chat.lastMessage ||
                              (chat.kind === "DIRECT"
                                ? "Private chat · Say hello"
                                : `${memberCount} ${memberCount === 1 ? "participant" : "participants"} · Group chat`)}
                          </span>
                        </span>
                        {chat.unreadCount > 0 ? (
                          <span className="grid min-w-5 h-5 place-items-center rounded-full bg-[#F5A800] px-1.5 text-xs font-bold text-[#102F49] shrink-0">
                            {chat.unreadCount}
                          </span>
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 dark:text-slate-600" />
                        )}
                      </button>
                    );
                  })}
                </div>
                {!acceptedChats.length && (
                  <p className="gc-side-empty">None yet</p>
                )}
                {!pendingInvitations.length && (
                  <p className="gc-side-note">No pending invitations</p>
                )}
              </div>
            </div>
          </aside>

          {/* RIGHT PANEL: CHAT WORKSPACE */}
          <main
            className={`min-h-[550px] min-w-0 flex-1 flex-col bg-white dark:bg-[#0c1420] lg:min-h-0 ${activeChatId ? "flex" : "hidden lg:flex"}`}
          >
            {!activeChat ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center select-none">
                <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800/80 dark:text-slate-500">
                  <MessageSquareText className="h-6 w-6 stroke-[1.5]" />
                </div>
                <h3 className="text-lg font-semibold text-[var(--color-text-primary)]">
                  {acceptedChats.length
                    ? "Pick a conversation"
                    : "No messages yet"}
                </h3>
                <p className="mt-1 max-w-sm text-base text-[var(--color-text-secondary)]">
                  {acceptedChats.length
                    ? "Choose a chat on the left to read and reply."
                    : canCreate
                      ? "Choose New message to chat privately with one person or create a group."
                      : pendingInvitations.length
                        ? "Accept the invitation on the left to join your group chat."
                        : "Private messages and group invitations from your faculty appear here."}
                </p>
              </div>
            ) : (
              <>
                {/* CONVERSATION HEADER */}
                <header className="flex flex-col gap-2 border-b border-slate-200/80 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-[#0e1726] sm:px-6">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => setActiveChatId(null)}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 lg:hidden"
                        aria-label="Back to conversations"
                      >
                        <ChevronLeft className="h-5 w-5" />
                      </button>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-lg font-bold text-[var(--color-text-primary)] dark:text-white">
                            {activeChat.title}
                          </h3>
                          {activeChat.isFacultyOnly && (
                            <span
                              title="Faculty only"
                              className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              Faculty
                            </span>
                          )}
                        </div>
                        {activeChat.description && (
                          <p className="mt-0.5 truncate text-sm text-[var(--color-text-secondary)]">
                            {activeChat.description}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-[var(--color-text-secondary)]">
                      {activeChat.kind === "DIRECT"
                        ? "Private chat"
                        : `${activeChat.participants.filter((item) => item.status === "accepted").length} joined · ${activeChat.participants.filter((item) => item.status === "pending").length} invited`}
                    </span>
                  </div>
                  {activeChat.kind !== "DIRECT" && (
                    <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pb-0.5 pt-0.5">
                      {activeChat.isAdmin && canCreate && (
                        <button
                          type="button"
                          className="min-h-11 rounded-xl border border-[var(--color-border)] px-3 text-sm font-semibold"
                          onClick={() => {
                            setAddingToChatId(activeChat.id);
                            setIsComposerOpen(true);
                          }}
                        >
                          Add people
                        </button>
                      )}
                      {activeChat.participants
                        .filter(
                          (participant) => participant.status !== "removed",
                        )
                        .slice(0, showAllMembers ? undefined : 6)
                        .map((participant) => (
                          <span
                            key={participant.id}
                            className="group flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200/80 bg-slate-50/80 px-2.5 py-0.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                          >
                            <span>{participant.name}</span>
                            <span className="text-slate-400">
                              · {participant.role}
                            </span>
                            {participant.isAdmin && (
                              <ShieldCheck className="h-3 w-3 text-emerald-500" />
                            )}
                            {activeChat.kind !== "DIRECT" &&
                              activeChat.isAdmin &&
                              participant.userId !== user?.id && (
                                <button
                                  type="button"
                                  onClick={() => removeParticipant(participant)}
                                  aria-label={`Remove ${participant.name}`}
                                  className="ml-0.5 hidden text-rose-500 hover:text-rose-700 group-hover:inline-block"
                                >
                                  <UserMinus className="h-3 w-3" />
                                </button>
                              )}
                          </span>
                        ))}
                      {activeChat.participants.length > 6 && (
                        <button
                          type="button"
                          className="min-h-11 px-3 text-sm font-semibold text-[var(--color-primary)]"
                          aria-expanded={showAllMembers}
                          onClick={() => setShowAllMembers((value) => !value)}
                        >
                          {showAllMembers
                            ? "Show fewer people"
                            : `View all ${activeChat.participants.length} people`}
                        </button>
                      )}
                    </div>
                  )}
                </header>

                {/* MESSAGES STREAM */}
                <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4 sm:p-6">
                  {activeMessages.map((item) => {
                    const mine =
                      item.senderId === user?.id ||
                      item.senderId === user?.email;
                    return (
                      <article
                        key={item.id}
                        className={`flex flex-col ${mine ? "items-end" : "items-start"}`}
                      >
                        <div
                          className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 shadow-2xs ${
                            mine
                              ? "rounded-br-xs bg-[var(--color-primary)] text-[var(--college-on-primary)] dark:bg-sky-400 dark:text-slate-950"
                              : "rounded-bl-xs border border-slate-200/80 bg-slate-50/70 text-slate-800 dark:border-slate-800 dark:bg-[#141f30] dark:text-slate-100"
                          }`}
                        >
                          <div
                            className={`mb-1 text-xs font-bold ${
                              mine
                                ? "text-sky-100/90 dark:text-slate-800 font-semibold"
                                : "text-[#58647A] dark:text-slate-400"
                            }`}
                          >
                            {item.senderName} · {item.senderRole}
                          </div>
                          <p className="whitespace-pre-wrap text-base leading-relaxed">
                            {item.message}
                          </p>
                        </div>
                        <time className="mt-1 px-1 text-xs text-[var(--color-text-secondary)]">
                          {formatMessageTime(item.createdAt)}
                        </time>
                      </article>
                    );
                  })}
                  {!activeMessages.length && (
                    <div className="flex h-full min-h-60 flex-col items-center justify-center text-center text-xs text-[var(--color-text-secondary)]">
                      <MessageSquareText className="h-8 w-8 stroke-[1.2] text-slate-300 dark:text-slate-600 mb-2" />
                      <p>No messages yet in this conversation.</p>
                      <p className="mt-0.5 text-base text-slate-400">
                        Send a message below to start collaborating.
                      </p>
                    </div>
                  )}
                  <div ref={messageEndRef} />
                </div>

                {/* MESSAGE INPUT COMPOSER */}
                <form
                  onSubmit={sendMessage}
                  className="border-t border-slate-200/80 bg-white p-3.5 dark:border-slate-800 dark:bg-[#0e1726] sm:px-6"
                >
                  <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2 transition focus-within:border-[var(--color-primary)] focus-within:bg-white focus-within:shadow-xs dark:border-slate-700 dark:bg-slate-800/40 dark:focus-within:border-sky-400 dark:focus-within:bg-[#0c1420]">
                    <textarea
                  aria-label="Message"
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      rows={1}
                      placeholder="Write a message… (Press Enter to send, Shift+Enter for new line)"
                      className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-2.5 py-1.5 text-base text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500"
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                    />
                    <button
                      type="submit"
                      disabled={!message.trim() || saving}
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[var(--color-primary)] text-[var(--college-on-primary)] transition hover:bg-[var(--color-primary-dark)] disabled:cursor-not-allowed disabled:opacity-40 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300"
                      aria-label="Send message"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              </>
            )}
          </main>
        </div>
      )}
    </section>
  );
}
