"use client";
import "./research-tasks.css";
import "./task-details-workspace.css";
import { WorkflowStartPanel } from "@/components/workflow/WorkflowStartPanel";
import { TitleProposalPanel } from "@/components/workflow/TitleProposalPanel";
import { SubmissionCommentHistory } from "@/components/documents/SubmissionComments";
import {
  SubmissionGradePanel,
  useSubmissionGrade,
} from "@/components/documents/SubmissionGradePanel";
import { AdviserTaskReview, needsAdviserApproval } from "@/components/workflow/AdviserTaskReview";

import { WorkflowAccessInbox } from "@/components/workflow/WorkflowAccessInbox";
import { resolveStudentWorkflow } from "@/lib/student-workflow-context";
import { requirementFingerprint, useTaskNoteDraft } from "@/components/offline/use-task-note-draft";
import { useOfflineReadOnly } from "@/components/offline/use-offline";
import { taskDraftKey } from "@/lib/offline/snapshot";
import { RevisionChecklist } from "@/components/documents/RevisionChecklist";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient, panelRequestHeaders } from "@/lib/api-client";
import { formatTaskDeadline } from "@/lib/workflow-deadlines";
import { Tag } from "@/components/ui/Tag";
import { TablePageSkeleton } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useAuth } from "@/hooks/use-auth";
import { getAcademicIdentity } from "@/lib/academic-identity";
import { calendarDaysUntil, relativeDays } from "@/lib/researcher-home";
import { WorkflowResourcesCard } from "@/components/workflow/WorkflowResourcesCard";
import { AdviserProfileModal } from "@/components/profile/AdviserProfileModal";
import { AdviserRequestProgressTracker } from "@/components/workflow/AdviserRequestProgressTracker";
import { AdviserRequestHistory } from "@/components/workflow/AdviserRequestHistory";
import { AdviserAssignmentNotice } from "@/components/workflow/AdviserChanges";
import { WithdrawAdviserRequestModal } from "@/components/workflow/WithdrawAdviserRequestModal";
import { Avatar } from "@/components/ui/Avatar";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  useActiveProject,
  useActiveProjectContext,
} from "@/providers/active-project-provider";
import {
  allowedUploadExtensions,
  buildDocumentSubmissionRequest,
  directUploadFileTypes,
  SUPPORTED_UPLOAD_TYPES,
  resolveStableSubmissionKey,
  submissionOptionKey,
  submissionOptionSummary,
  type StableSubmissionKey,
  type TaskSubmissionOption,
  type TaskSubmissionOptionsResponse,
  uploadFileCompatibility,
  uploadSubmissionSummary,
} from "@/lib/task-submission";
import {
  legacyTaskDetailsHref,
  studentTaskDetailsHref,
  studentTasksHref,
} from "@/lib/student-task-navigation";

const memberName = (member: any) =>
  `${member?.user?.firstName || ""} ${member?.user?.lastName || ""}`.trim();
const userName = (user: any) =>
  `${user?.firstName || ""} ${user?.lastName || ""}`.trim() || "Group member";
const EMPTY_SUBMISSION_OPTIONS: TaskSubmissionOption[] = [];

function taskDisplayStatus(task: any, currentSequence: number) {
  if (task.isTitleProposal && task.titleProposal) return task.titleProposal.status;
  if (task.previewOnly) return task.locked ? "LOCKED" : "READY_TO_START";
  if (task.conditionMessage) return "LOCKED";
  if (task.isAdviserMilestone) {
    if (task.adviserMilestone?.status === "APPROVED") return "APPROVED";
    if (task.locked) return "LOCKED";
    return task.adviserMilestone?.status || "NOT_STARTED";
  }
  return (
    task.submission?.status ||
    (task.stage.sequence < currentSequence
      ? "COMPLETED"
      : task.locked
        ? "LOCKED"
        : "IN_PROGRESS")
  );
}

export default function ResearchTasksPage() {
  const { user } = useAuth();
  const workflowSeal = getAcademicIdentity({ college: user?.college, program: user?.program })?.logoSrc;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { taskId: routeTaskId } = useParams<{ taskId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedWorkflowId = searchParams.get("workflowId");
  const { activeProjectId: sharedProjectId } = useActiveProjectContext();
  const legacyTaskId = searchParams.get("taskId");
  const requestedTaskId = routeTaskId || legacyTaskId;
  const [file, setFile] = useState<File | null>(null);
  const [submissionKey, setSubmissionKey] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submissionInFlightRef = useRef(false);
  const preparedTaskIdRef = useRef<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [startedTaskOverride, setStartedTaskOverride] = useState<any | null>(
    null,
  );
  const [workflowCode, setWorkflowCode] = useState("");
  const [taskFilter, setTaskFilter] = useState<"all" | "approved" | "remaining">("all");
  const [taskSort, setTaskSort] = useState<"priority" | "order">("priority");
  const [taskView, setTaskView] = useState<"cards" | "list">(() => {
    try {
      return window.localStorage.getItem("advisio_tasks_view") === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });
  const chooseTaskView = (view: "cards" | "list") => {
    setTaskView(view);
    try {
      window.localStorage.setItem("advisio_tasks_view", view);
    } catch {
      // The choice still applies for this visit when storage is unavailable.
    }
  };
  const [activeSection, setActiveSection] = useState<
    "requirements" | "resources"
  >("requirements");

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["student", "workflow-tasks", sharedProjectId, requestedWorkflowId],
    queryFn: async () => {
      const [list, enrollmentList] = await Promise.all([
        apiClient.get<{ projects: any[] }>("/api/research"),
        apiClient.get<{ enrollments: any[]; removedWorkflowIds?: string[] }>(
          "/api/workflows/enrollments/me",
        ),
      ]);
      const projects = list.projects || [];
      const selectedProject = sharedProjectId
        ? projects.find((candidate: any) => candidate.id === sharedProjectId)
        : projects.length === 1
          ? projects[0]
          : undefined;
      const enrollments = enrollmentList.enrollments || [];
      const { activeEnrollment, workflowProject } = resolveStudentWorkflow(
        enrollments, selectedProject, requestedWorkflowId, !sharedProjectId || selectedProject ? projects : [],
      );
      const project = workflowProject || selectedProject;
      const stages = activeEnrollment
        ? (workflowProject
            ? workflowProject.workflowInstance?.workflow?.stages
            : activeEnrollment.workflow?.stages) || []
        : [];
      const workflowProjection = workflowProject
        ? await apiClient.get<{ milestones: any[] }>(
            `/api/research/${workflowProject.id}/manuscript-workflow`,
          )
        : null;
      // The projection reconciles milestones added after earlier approvals.
      const currentSequence =
        workflowProjection?.milestones.find((milestone: any) => milestone.isCurrent)?.sequence ||
        workflowProject?.workflowInstance?.currentStage?.sequence || stages[0]?.sequence || 0;
      const milestoneProgress = new Map(
        (workflowProjection?.milestones || []).map((milestone: any) => [
          milestone.id,
          milestone,
        ]),
      );
      const submissions = new Map(
        (workflowProject?.taskSubmissions || []).map((submission: any) => [
          submission.taskId,
          submission,
        ]),
      );
      const tasks = stages.flatMap((stage: any) => {
        const progress = milestoneProgress.get(stage.id) as any;
        const blockedByCondition = progress?.isBlocked === true || (!workflowProject && Boolean(stage.requiredMilestoneId));
        const earlierApprovalGate = stages.some((prior: any) => prior.sequence >= currentSequence && prior.sequence < stage.sequence && prior.requiresApproval);
        const conditionMessage = blockedByCondition ? `Complete and obtain approval for “${progress?.requiredMilestone?.name || stages.find((item: any) => item.id === stage.requiredMilestoneId)?.name || "the required milestone"}” first.` : null;
        if (stage.milestoneType === "ADVISER_SELECTION")
          return [
            {
              id: `milestone-${stage.id}`,
              title: stage.name,
              instructions:
                stage.description ||
                "Select an adviser and wait for their official acceptance.",
              dueDays: stage.deadlineDays,
              allowedFileTypes: "",
              isRequired: true,
              stage,
              submission: null,
              locked: blockedByCondition || stage.sequence > currentSequence,
              conditionMessage,
              milestoneOnly: true,
              isAdviserMilestone: true,
              adviserMilestone: progress?.adviserMilestone || {
                status: "NOT_STARTED",
              },
              requiresDocument: false,
              previewOnly: !workflowProject,
            },
          ];
        if (stage.milestoneType === "TITLE_PROPOSAL")
          return [{ id: `milestone-${stage.id}`, title: stage.name, instructions: stage.description, stage, milestoneOnly: true, requiresDocument: false, isTitleProposal: true, locked: blockedByCondition || (workflowProject ? stage.sequence > currentSequence : stage.id !== stages[0]?.id), previewOnly: !workflowProject, titleProposal: progress?.titleProposal }];
        if (stage.requiresDocument === false)
          return [
            {
              id: `milestone-${stage.id}`,
              title: stage.name,
              instructions:
                stage.description ||
                "Complete this professor-created project milestone.",
              dueDays: stage.deadlineDays,
              allowedFileTypes: "",
              isRequired: true,
              stage,
              submission: null,
              locked: blockedByCondition || (stage.sequence > currentSequence && (stage.requiresApproval || earlierApprovalGate)),
              conditionMessage,
              milestoneOnly: true,
              requiresDocument: false,
              previewOnly: !workflowProject,
            },
          ];
        const requirements = stage.tasks || [];
        if (requirements.length)
          return requirements.map((task: any) => ({
            ...task,
            stage,
            submission: submissions.get(task.id),
            locked: blockedByCondition || (stage.sequence > currentSequence && (stage.requiresApproval || earlierApprovalGate)),
            conditionMessage,
            milestoneOnly: false,
            requiresDocument: true,
            previewOnly: !workflowProject,
          }));
        return [
          {
            id: `milestone-${stage.id}`,
            title: stage.name,
            instructions:
              stage.description ||
              "Complete this professor-created project milestone.",
            dueDays: stage.deadlineDays,
            allowedFileTypes: "PDF,DOCX",
            isRequired: true,
            stage,
            submission: null,
            locked: blockedByCondition || (stage.sequence > currentSequence && (stage.requiresApproval || earlierApprovalGate)),
            conditionMessage,
            milestoneOnly: true,
            requiresDocument: true,
            previewOnly: !workflowProject,
          },
        ];
      });
      return {
        project,
        projects,
        tasks,
        enrollments,
        activeEnrollment,
        workflowProject,
        removedWorkflowIds: enrollmentList.removedWorkflowIds || [],
      };
    },
    refetchOnWindowFocus: true,
    refetchInterval: 5000,
  });
  const projectSelection = useActiveProject(data?.projects || []);
  const projectedSelectedTask = requestedTaskId
    ? data?.tasks?.find((task: any) => task.id === requestedTaskId) || null
    : null;
  const selectedTask =
    startedTaskOverride?.id === requestedTaskId
      ? startedTaskOverride
      : projectedSelectedTask;

  const workflowId = data?.activeEnrollment?.workflowId;
  const readOnly = useOfflineReadOnly();
  const noteDraft = useTaskNoteDraft({
    draftKey: selectedTask ? taskDraftKey(data?.workflowProject?.id, workflowId, selectedTask.id) : null,
    title: selectedTask?.title || "Submission note", fingerprint: requirementFingerprint(selectedTask),
    initialNote: selectedTask?.submission?.note || "", value: note, onChange: setNote,
  });
  const { data: workflowResources } = useQuery({
    queryKey: ["workflow-resources", workflowId],
    queryFn: () =>
      apiClient.get<{ resources: any[]; canManage: boolean }>(
        `/api/workflows/${workflowId}/resources`,
      ),
    enabled: Boolean(workflowId),
    staleTime: 30_000,
  });

  useEffect(() => {
    if (routeTaskId || !legacyTaskId) return;
    const destination = legacyTaskDetailsHref(`?${searchParams.toString()}`);
    if (destination) navigate(destination, { replace: true });
  }, [legacyTaskId, navigate, routeTaskId, searchParams]);

  useEffect(() => {
    if (!selectedTask || preparedTaskIdRef.current === selectedTask.id) return;
    preparedTaskIdRef.current = selectedTask.id;
    setFile(null);
    setSubmissionKey(crypto.randomUUID());
    setNote(selectedTask.submission?.note || "");
    setMessage(null);
  }, [selectedTask]);

  const openTask = (task: any) => {
    setStartedTaskOverride(null);
    navigate(studentTaskDetailsHref(task.id, data?.project?.id, workflowId));
  };

  const selectSubmissionFile = (nextFile: File | null) => {
    const currentFingerprint = file
      ? `${file.name}:${file.size}:${file.lastModified}`
      : null;
    const nextFingerprint = nextFile
      ? `${nextFile.name}:${nextFile.size}:${nextFile.lastModified}`
      : null;
    if (currentFingerprint !== nextFingerprint) {
      setSubmissionKey(crypto.randomUUID());
    }
    setFile(nextFile);
  };

  const finishSubmission = async (successMessage: string) => {
    let localDraftRemoved = true;
    try { await noteDraft.clear(); } catch { localDraftRemoved = false; }
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["student", "workflow-tasks"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["task-submission-options"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["student-manuscript-workflow"],
      }),
      queryClient.invalidateQueries({ queryKey: ["notifications"] }),
    ]);
    setFile(null);
    setNote("");
    setMessage(localDraftRemoved ? successMessage : `${successMessage} Your local draft could not be removed; remove it from Offline settings when storage is available.`);
  };

  const submitUploadedRequirement = async () => {
    if (readOnly) throw new Error("Reconnect to submit. Your note remains saved on this device.");
    if (noteDraft.needsReview || noteDraft.failed) throw new Error("Review and save your local draft before submitting.");
    if (!selectedTask || !data?.workflowProject || selectedTask.previewOnly || !file || selectedTask.milestoneOnly)
      throw new Error("Choose a file before submitting.");
    const allowed = String(selectedTask.allowedFileTypes || "PDF,DOCX")
      .split(",")
      .map((type: string) => type.trim().toLowerCase());
    const extension = file.name.split(".").pop()?.toLowerCase() || "";
    if (allowed.includes("all")
      ? !SUPPORTED_UPLOAD_TYPES.some((type) => type.toLowerCase() === extension)
      : !allowed.includes(extension))
      throw new Error(
        `Choose one of the allowed formats: ${selectedTask.allowedFileTypes}.`,
      );
    if (!submissionKey)
      throw new Error(
        "The submission session expired. Close and reopen the task.",
      );
    if (submissionInFlightRef.current)
      throw new Error("This submission is already being processed.");
    submissionInFlightRef.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("title", `${selectedTask.title} - ${data.project.title}`);
      formData.append("researchId", data.workflowProject.id);
      formData.append("idempotencyKey", submissionKey || crypto.randomUUID());
      if (note.trim()) formData.append("note", note.trim());
      await apiClient.upload(
        `/api/workflows/tasks/${selectedTask.id}/submissions/upload`,
        formData,
      );
      await finishSubmission("Requirement submitted for the entire group.");
    } catch (error: any) {
      setMessage(error?.message || "Unable to submit this requirement.");
      throw error;
    } finally {
      submissionInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const submitDocumentRequirement = async (
    option: TaskSubmissionOption,
    idempotencyKey: string,
  ) => {
    if (readOnly) throw new Error("Reconnect to submit. Your note remains saved on this device.");
    if (noteDraft.needsReview || noteDraft.failed) throw new Error("Review and save your local draft before submitting.");
    if (!selectedTask || !data?.workflowProject || selectedTask.previewOnly || selectedTask.milestoneOnly)
      throw new Error("The task submission context is unavailable.");
    if (submissionInFlightRef.current)
      throw new Error("This submission is already being processed.");
    const request = buildDocumentSubmissionRequest(option, {
      taskId: selectedTask.id,
      researchId: data.workflowProject.id,
      milestoneId: selectedTask.stage.id,
      idempotencyKey,
      note: note.trim() || undefined,
    });
    submissionInFlightRef.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      await apiClient.post(request.endpoint, request.body);
      await finishSubmission(
        option.kind === "GOOGLE_DOC_PDF_SNAPSHOT"
          ? "Google document frozen and submitted for faculty review."
          : "Exact document version submitted for faculty review.",
      );
    } catch (error: any) {
      setMessage(error?.message || "Unable to submit this document.");
      throw error;
    } finally {
      submissionInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const startMilestoneTask = async () => {
    if (!selectedTask?.milestoneOnly || !data?.workflowProject || selectedTask.previewOnly) return;
    setStarting(true);
    setMessage(null);
    try {
      const response = await apiClient.post<{
        task: any | null;
        requiresDocument: boolean;
      }>(`/api/workflows/stages/${selectedTask.stage.id}/start`, {
        researchId: data.workflowProject.id,
      });
      const startedTask = response.task
        ? {
            ...response.task,
            stage: selectedTask.stage,
            submission: null,
            locked: false,
            milestoneOnly: false,
            requiresDocument: true,
          }
        : {
            ...selectedTask,
            milestoneOnly: false,
            noDocumentRequired: true,
            requiresDocument: false,
          };
      setStartedTaskOverride(response.task ? null : startedTask);
      await queryClient.invalidateQueries({
        queryKey: ["student", "workflow-tasks"],
      });
      navigate(studentTaskDetailsHref(startedTask.id, data.workflowProject.id), {
        replace: true,
      });
      setMessage(
        "Task started. Your group can now upload and submit the required file.",
      );
    } catch (error: any) {
      setMessage(error?.message || "Unable to start this task.");
    } finally {
      setStarting(false);
    }
  };

  const openSubmissionVersion = async (version: any) => {
    if (!version?.googleDriveFileId)
      return void setMessage("The stored signed PDF is unavailable.");
    try {
      const token = localStorage.getItem("advisio_token");
      const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
      const response = await fetch(
        `${apiBase}/api/documents/files/${version.googleDriveFileId}`,
        {
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...panelRequestHeaders() },
        },
      );
      if (!response.ok) throw new Error("Unable to open the signed PDF.");
      const url = URL.createObjectURL(await response.blob());
      window.open(url, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error: any) {
      setMessage(error.message || "Unable to open the signed PDF.");
    }
  };

  if (isPending) return <TablePageSkeleton />;
  if (isError)
    return (
      <div className="m-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        Requirements could not be loaded.{" "}
        <button onClick={() => refetch()} className="font-extrabold underline">
          Retry
        </button>
      </div>
    );

  const tasks = data?.tasks || [];
  const project = data?.project;
  const enrollments = data?.enrollments || [];
  const activeEnrollment = data?.activeEnrollment;
  const workflowProject = data?.workflowProject;
  const workflowAccessRemoved =
    !activeEnrollment &&
    (project?.workflowAccessRemoved || !!data?.removedWorkflowIds?.length);
  const acceptedWorkflowName = searchParams.get("workflowAccepted");
  const invitationDeclined = searchParams.get("invitation") === "declined";
  const currentSequence =
    workflowProject?.workflowInstance?.currentStage?.sequence || 0;
  const isApprovedTask = (task: any) =>
    task.isAdviserMilestone ? task.adviserMilestone?.status === "APPROVED" :
    task.submission?.status === "APPROVED" || task.stage.sequence < currentSequence;
  const completed = tasks.filter(isApprovedTask).length;
  // Priority puts work needing attention first, then current work, then work
  // awaiting review, then locked stages, then approved ones; stage order breaks
  // ties. "Stage order" follows the professor's sequence exactly.
  const priorityRank = (task: any) => {
    const status = taskDisplayStatus(task, currentSequence);
    if (["REVISION_REQUIRED", "REJECTED", "DECLINED"].includes(status)) return 0;
    if (["IN_PROGRESS", "NOT_STARTED", "READY_TO_START"].includes(status)) return 1;
    if (["SUBMITTED", "UNDER_REVIEW", "PENDING_ADVISER", "AWAITING_REASSIGNMENT"].includes(status)) return 2;
    if (status === "LOCKED") return 3;
    return 4;
  };
  const filteredTasks =
    taskFilter === "approved"
      ? tasks.filter(isApprovedTask)
      : taskFilter === "remaining"
        ? tasks.filter((task: any) => !isApprovedTask(task))
        : tasks;
  const visibleTasks =
    taskSort === "priority"
      ? filteredTasks
          .map((task: any, index: number) => ({ task, index, rank: priorityRank(task) }))
          .sort((a: any, b: any) => a.rank - b.rank || a.index - b.index)
          .map(({ task }: any) => task)
      : filteredTasks;
  const taskFilters = [
    { id: "all" as const, label: "Total requirements", count: tasks.length },
    { id: "approved" as const, label: "Approved", count: completed },
    { id: "remaining" as const, label: "Remaining", count: Math.max(0, tasks.length - completed) },
  ];
  const activeMembers = (workflowProject?.members || []).filter(
    (member: any) =>
      !member.leftAt && ["LEADER", "MEMBER"].includes(member.projectRole),
  );
  const adviser = (workflowProject?.members || []).find(
    (member: any) => !member.leftAt && member.projectRole === "ADVISER",
  );
  const isLeader = activeMembers.some(
    (member: any) =>
      member.projectRole === "LEADER" &&
      (member.userId === user?.id || member.user?.id === user?.id),
  );

  if (requestedTaskId && workflowAccessRemoved) {
    return (
      <TaskDetailsUnavailable
        title="Workflow access removed"
        explanation="Your access to this workflow was removed by the professor. Contact your professor if this was a mistake."
        backHref={studentTasksHref(project?.id)}
      />
    );
  }

  if (requestedTaskId) {
    if (!workflowProject && !selectedTask?.previewOnly) {
      const explanation = projectSelection.invalidRequestedProjectId
        ? "That project is unavailable or you do not have access to it."
        : "Select an authorized research project before opening this milestone.";
      return (
        <TaskDetailsUnavailable
          title="Milestone unavailable"
          explanation={explanation}
          backHref={studentTasksHref(project?.id)}
        />
      );
    }
    if (!selectedTask) {
      return (
        <TaskDetailsUnavailable
          title="Milestone not found"
          explanation="This task is not part of the selected project's assigned workflow."
          backHref={studentTasksHref(project.id)}
        />
      );
    }
    return (
      <MilestoneDetailsWorkspace
        task={selectedTask}
        project={workflowProject}
        backHref={studentTasksHref(project?.id, workflowId)}
        members={activeMembers}
        adviser={adviser}
        isLeader={isLeader}
        file={file}
        note={note}
        message={message}
        submitting={submitting}
        starting={starting}
        onFile={selectSubmissionFile}
        onNote={noteDraft.change}
        noteDisabled={!noteDraft.ready || submitting}
        noteStatus={noteDraft.controls}
        draftNeedsReview={noteDraft.needsReview || noteDraft.failed}
        readOnly={readOnly}
        onStart={startMilestoneTask}
        onSubmitUpload={submitUploadedRequirement}
        onSubmitDocument={submitDocumentRequirement}
        onOpenSigned={openSubmissionVersion}
      />
    );
  }

  return (
    <div className="research-tasks">
      <WorkflowAccessInbox />
      {message && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-950/30 p-3.5 text-sm font-semibold text-blue-900 dark:text-blue-200">
          {message}
        </div>
      )}

      {workflowAccessRemoved && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
        >
          Your access to this workflow was removed by the professor. Contact
          your professor if this was a mistake.
        </div>
      )}

      {acceptedWorkflowName && activeEnrollment && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
          <i className="ti ti-circle-check mt-0.5 text-lg" />
          <div>
            <strong className="block">Workflow invitation accepted</strong>
            <span>
              You joined {acceptedWorkflowName}. Its milestones are now
              available in Tasks & Requirements.
            </span>
          </div>
        </div>
      )}

      {invitationDeclined && (
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
          <i className="ti ti-info-circle mt-0.5 text-lg" />
          <span>
            The workflow invitation was not accepted. You can use the invitation
            link again while it remains valid.
          </span>
        </div>
      )}

      {(data?.projects?.length || 0) > 1 && (
        <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card-soft)] sm:p-5">
          <label
            htmlFor="task-project"
            className="mb-2 block text-sm font-extrabold uppercase tracking-wider text-slate-500"
          >
            Workflow or research project
          </label>
          <select
            id="task-project"
            value={project?.id || ""}
            onChange={(event) => {
              setStartedTaskOverride(null);
              const projectId = event.target.value;
              projectSelection.selectProject(projectId || null);
            }}
            className="h-11 w-full max-w-xl rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 text-base font-semibold text-[var(--color-text-primary)] outline-none focus:border-[var(--color-primary)]"
          >
            <option value="">Select a workflow or project</option>
            {data.projects.map((candidate: any) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.groupName || candidate.title || candidate.workflowInstance?.workflow?.name || "Research workflow"}
              </option>
            ))}
          </select>
          {!project && (
            <p className="mt-2 text-base text-slate-500">
              {projectSelection.invalidRequestedProjectId
                ? "That project is unavailable or you do not have access to it. Choose an authorized project."
                : "Choose a project to view its requirements and submission history."}
            </p>
          )}
        </section>
      )}

      <section className={`grid gap-4 ${enrollments.length === 0 ? "lg:grid-cols-[minmax(0,1.45fr)_minmax(320px,.75fr)]" : ""}`}>
        <div className="rt-workflow">
          {workflowSeal && <img className="rt-workflow-seal" src={workflowSeal} alt="" aria-hidden="true" draggable={false} />}
          <div className="rt-workflow-heading" data-guide="class-status">
            <div>
              <p className="rt-eyebrow">
                Active workflow
              </p>
              {activeEnrollment ? (
                <>
                  <h1 className="rt-workflow-title">
                    {activeEnrollment.workflow.name}
                  </h1>
                  <p className="rt-professor">
                    {activeEnrollment.workflow.creator
                      ? `Professor: ${`${activeEnrollment.workflow.creator.firstName || ""} ${activeEnrollment.workflow.creator.lastName || ""}`.trim() || activeEnrollment.workflow.creator.email}`
                      : "Professor-created research workflow"}
                  </p>
                </>
              ) : (
                <>
                  <h1 className="rt-workflow-title">
                    {workflowAccessRemoved
                      ? "Workflow access removed"
                      : "No workflow joined yet"}
                  </h1>
                  <p className="rt-professor">
                    {workflowAccessRemoved
                      ? "Contact your professor to discuss access."
                      : "Use the code or invitation link provided by your professor."}
                  </p>
                </>
              )}
            </div>
            <p className={`rt-workflow-state ${activeEnrollment ? "rt-workflow-state--active" : ""}`}>
              {activeEnrollment
                ? "Active"
                : workflowAccessRemoved
                  ? "Removed"
                  : "Not joined"}
            </p>
          </div>
          {activeEnrollment && (
            <div className="rt-workflow-metadata">
              <Info
                icon="ti-list-check"
                label="Milestones"
                value={`${activeEnrollment.workflow.stages?.length || 0} stages`}
              />
              <Info
                icon="ti-calendar-check"
                label="Joined"
                value={new Date(activeEnrollment.joinedAt).toLocaleDateString()}
              />
              <Info
                icon="ti-progress"
                label="Current status"
                value={
                  workflowProject?.workflowInstance?.currentStage?.name ||
                  activeEnrollment?.workflow?.stages?.[0]?.name || "Ready to begin"
                }
              />
            </div>
          )}
          {enrollments.length > 1 && (
            <label className="mt-4 block text-sm font-semibold">
              Joined workflow
              <select
                data-guide="class-selector"
                value={workflowId || ""}
                onChange={(event) => {
                  setStartedTaskOverride(null);
                  setSearchParams((params) => {
                    params.set("workflowId", event.target.value);
                    return params;
                  });
                }}
                className="mt-2 block w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
              >
                {enrollments.map((enrollment: any) => (
                  <option key={enrollment.workflowId} value={enrollment.workflowId}>
                    {enrollment.workflow.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {enrollments.length === 0 && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const code = workflowCode.trim().toUpperCase();
              if (code)
                navigate(`/student/workflows/join/${encodeURIComponent(code)}`);
            }}
            className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6"
          >
            <p className="text-sm font-semibold uppercase tracking-wider text-[var(--color-primary)]">
              Join a class
            </p>
            <h2 className="mt-1 text-lg font-semibold text-[var(--color-text-primary)]">
              Enter professor invitation code
            </h2>
            <p className="mt-1 text-base leading-5 text-slate-500">
              Review the class details, then send a request for your professor to approve.
            </p>
            <div className="mt-4 flex gap-2">
              <input
                value={workflowCode}
                onChange={(event) =>
                  setWorkflowCode(event.target.value.toUpperCase())
                }
                maxLength={32}
                placeholder="Invitation code"
                data-guide="class-code"
                className="min-w-0 flex-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 font-mono text-base font-bold uppercase text-[var(--color-text-primary)] outline-none focus:border-[var(--color-primary)]"
              />
              <button
                type="submit"
                disabled={!workflowCode.trim()}
                data-guide="class-review"
                className="rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                Review
              </button>
            </div>
          </form>
        )}
      </section>

      <nav
        role="tablist"
        aria-label="Tasks and workflow resources"
        className="rt-tabs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === "requirements"}
          data-guide="class-requirements"
          onClick={() => setActiveSection("requirements")}
          className="rt-tab"
        >
          <i className="ti ti-checklist" aria-hidden="true" /> Requirements
          <span className="rt-tab-count">
            {tasks.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === "resources"}
          onClick={() => setActiveSection("resources")}
          className="rt-tab"
        >
          <i className="ti ti-books" aria-hidden="true" /> Guides &amp; Templates
          <span className="rt-tab-count">
            {workflowResources?.resources?.length || 0}
          </span>
        </button>
      </nav>

      {activeSection === "requirements" ? (
        <>
          <div className="rt-statistics rt-filters" role="group" aria-label="Filter requirements">
            {taskFilters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={taskFilter === filter.id}
                onClick={() => setTaskFilter(filter.id)}
              >
                <span>{filter.label}</span>
                <strong data-tone={filter.id}>{filter.count}</strong>
              </button>
            ))}
            <label className="rt-sort">
              <span>Sort</span>
              <select value={taskSort} onChange={(event) => setTaskSort(event.target.value as "priority" | "order")}>
                <option value="priority">Priority</option>
                <option value="order">Stage order</option>
              </select>
            </label>
            <div className="rt-view" role="group" aria-label="Requirement layout">
              <button type="button" aria-pressed={taskView === "cards"} aria-label="Card view" title="Card view" onClick={() => chooseTaskView("cards")}>
                <i className="ti ti-layout-grid" aria-hidden="true" />
              </button>
              <button type="button" aria-pressed={taskView === "list"} aria-label="List view" title="List view" onClick={() => chooseTaskView("list")}>
                <i className="ti ti-list" aria-hidden="true" />
              </button>
            </div>
          </div>

          {!tasks.length ? (
            <Empty
              text={
                activeEnrollment
                  ? "Your professor has not added milestones to this workflow yet."
                  : "Join a professor workflow, then register a project to receive its requirements."
              }
            />
          ) : (
            <section data-tour="task-records" className={`rt-milestones ${taskView === "list" ? "rt-milestones--list" : ""}`}>
              {!workflowProject && (
                <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
                  <i className="ti ti-eye mt-0.5 text-lg" />
                  <div>
                    <strong className="block">Ready to begin</strong>
                    <span>
                      Open a milestone and start working with your group or individually.
                      A registered research title is not required. Follow your professor&apos;s milestone order.
                    </span>
                  </div>
                </div>
              )}
              {!visibleTasks.length && (
                <p className="rt-filter-empty">
                  {taskFilter === "approved" ? "No approved requirements yet." : "Every requirement is approved."}{" "}
                  <button type="button" onClick={() => setTaskFilter("all")}>Show all requirements</button>
                </p>
              )}
              {visibleTasks.map((task: any) => {
                const status = taskDisplayStatus(task, currentSequence);
                return (
                  <article
                    key={task.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openTask(task)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ")
                        openTask(task);
                    }}
                    className="rt-milestone"
                    data-guide={task.id === (tasks.find((candidate: any) => candidate.stage.sequence === currentSequence)?.id || tasks[0]?.id) ? "task-open" : undefined}
                    data-guide-name={task.title}
                    data-status={status}
                  >
                    <div className="rt-card-layout">
                      <div className="rt-card-content">
                        <div className="rt-stage-row">
                          <p className="rt-stage">
                            <span className="rt-stage-topic">{task.stage.topic?.title || "Ungrouped milestones"} · </span>
                            Stage {task.stage.sequence}
                          </p>
                          {(status === "IN_PROGRESS" ||
                            status === "NOT_STARTED") && (
                            <span className="rt-active-label">
                              {task.isAdviserMilestone
                                ? "Adviser Milestone"
                                : "Active Milestone"}
                            </span>
                          )}
                        </div>
                        <h2 className="rt-task-title">
                          {task.title}
                        </h2>
                        {task.conditionMessage && <p className="rt-condition mt-2 text-sm font-semibold text-amber-700 dark:text-amber-300">{task.conditionMessage}</p>}
                        <p className="rt-description">
                          {task.adviserMilestone?.status === "AWAITING_REASSIGNMENT" ? "Your adviser ended the assignment. Your coordinator will choose and approve a replacement. View details for the reason and date." : task.instructions}
                        </p>
                        <div className="rt-metadata">
                          {needsAdviserApproval(task) && <span>Adviser approval required</span>}
                          <span className="rt-due">
                            {formatTaskDeadline(task)}
                          </span>
                          {!task.milestoneOnly && (
                            <span>
                              {task.allowedFileTypes === "ALL" ? "All supported files" : task.allowedFileTypes}
                            </span>
                          )}
                          <span>
                            Shared with {activeMembers.length || 1} member
                            {activeMembers.length === 1 ? "" : "s"}
                          </span>
                        </div>
                        {task.submission && (
                          <p className="rt-submission">
                            Submitted by:{" "}
                            <span className="font-semibold">
                              {userName(task.submission.submittedByUser)}
                            </span>{" "}
                            ·{" "}
                            {new Date(
                              task.submission.submittedAt,
                            ).toLocaleString()}
                          </p>
                        )}
                      </div>
                      <div className="rt-card-aside">
                        <Tag
                          className="rt-status"
                          icon={status === "LOCKED" ? <i className="ti ti-lock" aria-hidden="true" /> : undefined}
                          variant={
                            status === "APPROVED" || status === "COMPLETED"
                              ? "success"
                              : status === "REVISION_REQUIRED" ||
                                  status === "REJECTED" ||
                                  status === "DECLINED"
                                ? "warn"
                                : "info"
                          }
                        >
                          {status.replace(/_/g, " ")}
                        </Tag>
                        <span className="rt-details">
                          View details
                          <i className="ti ti-chevron-right" aria-hidden="true" />
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          )}
        </>
      ) : (
        <div className="rt-resources"><WorkflowResourcesCard workflowId={workflowId} /></div>
      )}
    </div>
  );
}

export function AdviserMilestoneAction({ task, project, isLeader }: any) {
  const queryClient = useQueryClient();
  const [profileOpen, setProfileOpen] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState<any | null>(null);
  const [withdrawModalOpen, setWithdrawModalOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [actionMessage, setActionMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const milestone = task.adviserMilestone || { status: "NOT_STARTED" };
  const status = milestone.status || "NOT_STARTED";
  const awaitingReassignment = status === "AWAITING_REASSIGNMENT";
  const adviserName = milestone.adviser
    ? `${milestone.adviser.firstName || ""} ${milestone.adviser.lastName || ""}`.trim() ||
      milestone.adviser.email
    : null;
  const initials = milestone.adviser
    ? `${milestone.adviser.firstName?.[0] || "A"}${milestone.adviser.lastName?.[0] || ""}`.toUpperCase()
    : "FA";
  const canSelect =
    isLeader && !awaitingReassignment && (status === "NOT_STARTED" || status === "DECLINED");
  const canWithdraw =
    isLeader && status === "PENDING_ADVISER" && milestone.requestId;

  const handleWithdraw = async (reason?: string) => {
    if (!milestone.requestId) return;
    try {
      setWithdrawing(true);
      setActionMessage(null);
      await apiClient.patch(
        `/api/adviser-requests/${milestone.requestId}/cancel`,
        { reason },
      );
      setWithdrawModalOpen(false);
      setActionMessage({
        type: "success",
        text: "Adviser request was withdrawn. Your research project may now select another faculty adviser.",
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["student", "workflow-tasks"],
        }),
        queryClient.invalidateQueries({ queryKey: ["student", "advisers"] }),
        queryClient.invalidateQueries({
          queryKey: ["student-manuscript-workflow"],
        }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);
    } catch (error: any) {
      setActionMessage({
        type: "error",
        text: error?.message || "Failed to withdraw adviser request.",
      });
    } finally {
      setWithdrawing(false);
    }
  };

  const handleOpenProfile = (adv?: any) => {
    setSelectedProfile(
      adv ||
        (milestone.adviser
          ? {
              ...milestone.adviser,
              name: adviserName,
              initials,
            }
          : null),
    );
    setProfileOpen(true);
  };

  return (
    <div className="space-y-6">
      {milestone.assignmentChange && <AdviserAssignmentNotice change={milestone.assignmentChange} />}
      {/* 1. Request Progress Tracker */}
      <AdviserRequestProgressTracker
        solo={project?.participationMode === "SOLO"}
        status={status}
        adviserName={adviserName}
        requestedAt={milestone.requestedAt}
        acceptedAt={milestone.acceptedAt}
        respondedAt={milestone.respondedAt}
        latestRequestStatus={milestone.requestStatus}
      />

      {/* Action feedback message banner */}
      {actionMessage && (
        <div
          className={`flex items-center gap-2.5 rounded-2xl border p-4 text-sm font-semibold ${
            actionMessage.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
              : "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200"
          }`}
          role="alert"
        >
          <i
            className={`ti ${
              actionMessage.type === "success"
                ? "ti-circle-check text-emerald-600 dark:text-emerald-400"
                : "ti-alert-circle text-rose-600 dark:text-rose-400"
            } text-lg shrink-0`}
          />
          <span className="flex-1">{actionMessage.text}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="text-xs font-bold underline opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 2. Main Milestone Status & Adviser Card */}
      <section className="rounded-2xl border border-[var(--color-primary)]/30 bg-[var(--color-primary-light)]/20 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-[var(--color-primary)]">
              Adviser Milestone
            </p>
            <h3 className="mt-1 text-lg font-bold text-[var(--color-text-primary)]">
              {status === "APPROVED"
                ? "Official Adviser Assigned"
                : awaitingReassignment
                  ? "Awaiting Coordinator Reassignment"
                : status === "PENDING_ADVISER"
                  ? "Waiting for Adviser Response"
                  : status === "DECLINED"
                    ? "Adviser Request Declined"
                    : "Select an Adviser"}
            </h3>
          </div>
          <Tag
            variant={
              status === "APPROVED"
                ? "success"
                : status === "DECLINED"
                  ? "warn"
                  : status === "PENDING_ADVISER"
                    ? "info"
                    : "neutral"
            }
          >
            {status.replace(/_/g, " ")}
          </Tag>
        </div>

        {/* Selected / Accepted / Previous Adviser Card */}
        {adviserName && (
          <div className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <Avatar
                  initials={initials}
                  size="lg"
                  colorVariant={status === "APPROVED" ? "success" : "info"}
                />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-extrabold text-base text-[var(--color-text-primary)]">
                      {adviserName}
                    </h4>
                    {status === "APPROVED" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/30 px-2 py-0.5 text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
                        <i className="ti ti-rosette-discount-check" /> Official
                        Adviser
                      </span>
                    )}
                  </div>
                  {milestone.adviser?.email && (
                    <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                      {milestone.adviser.email}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => handleOpenProfile()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs font-bold text-[var(--color-primary)] hover:bg-[var(--color-primary-light)] transition cursor-pointer"
                >
                  <i className="ti ti-id" aria-hidden="true" />
                  View Faculty Profile
                </button>
              </div>
            </div>

            {/* Timestamps */}
            <div className="mt-3.5 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-[var(--color-border)]/60 pt-3 text-xs text-[var(--color-text-secondary)]">
              {milestone.requestedAt && (
                <span>
                  <strong className="text-[var(--color-text-primary)]">
                    Requested:
                  </strong>{" "}
                  {new Date(milestone.requestedAt).toLocaleString()}
                </span>
              )}
              {milestone.acceptedAt && (
                <span>
                  <strong className="text-[var(--color-text-primary)]">
                    Assigned:
                  </strong>{" "}
                  {new Date(milestone.acceptedAt).toLocaleString()}
                </span>
              )}
              {status === "DECLINED" && milestone.respondedAt && (
                <span>
                  <strong className="text-amber-700 dark:text-amber-400">
                    Declined:
                  </strong>{" "}
                  {new Date(milestone.respondedAt).toLocaleString()}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Decline remarks banner */}
        {status === "DECLINED" && milestone.responseNote && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <strong className="block font-bold text-sm mb-1">
              Adviser Decline Reason
            </strong>
            <p className="whitespace-pre-wrap">{milestone.responseNote}</p>
          </div>
        )}

        {/* Action States & Decision Controls */}
        <div className="mt-5 pt-4 border-t border-[var(--color-primary)]/20">
          {status === "APPROVED" ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30 p-4 text-sm text-emerald-900 dark:text-emerald-200 flex items-start gap-3">
              <i className="ti ti-check-double text-xl text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-bold">Milestone Completed</strong>
                <p className="mt-0.5 text-xs text-emerald-800 dark:text-emerald-300">
                  {adviserName} is your assigned adviser. This
                  milestone is complete without requiring document submission.
                  Your research may proceed to the next
                  milestone.
                </p>
              </div>
            </div>
          ) : awaitingReassignment ? (
            <p className="text-sm text-[var(--color-text-secondary)]">Your previous adviser is no longer assigned. Your research coordinator will select and approve a replacement. The old acceptance is kept in Request History below.</p>
          ) : status === "PENDING_ADVISER" ? (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-900/60 dark:bg-blue-950/30 p-4 text-sm text-blue-900 dark:text-blue-200">
                <div className="flex items-start gap-2.5">
                  <i className="ti ti-hourglass-low text-lg text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="block font-bold">Request Pending</strong>
                    <span className="text-xs text-blue-800 dark:text-blue-300">
                      Your invitation has been sent to{" "}
                      {adviserName || "the adviser"}. You will be notified as
                      soon as they make a decision.
                    </span>
                  </div>
                </div>

                {canWithdraw && (
                  <button
                    type="button"
                    onClick={() => setWithdrawModalOpen(true)}
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200 dark:hover:bg-rose-900/40 px-3.5 py-2 text-xs font-bold transition shadow-2xs cursor-pointer"
                  >
                    <i className="ti ti-arrow-back-up text-sm" />
                    Withdraw Request
                  </button>
                )}
              </div>

              {!isLeader && (
                <p className="text-xs text-[var(--color-text-secondary)] italic">
                  Note: Only the research group leader can withdraw or modify
                  this pending request.
                </p>
              )}
            </div>
          ) : canSelect ? (
            <div className="space-y-3">
              <p className="text-xs text-[var(--color-text-secondary)]">
                {status === "DECLINED"
                  ? "You may browse the Adviser Pool to select another faculty member with available slots."
                  : "Browse verified faculty members in the Adviser Pool to submit an official adviser request."}
              </p>
              <Link
                to={`/student/adviser-pool?projectId=${encodeURIComponent(project?.id || "")}&milestoneId=${encodeURIComponent(task.stage.id)}&workflowId=${encodeURIComponent(task.stage.workflowId)}`}
                className="adviser-selection-action inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] px-5 py-3 text-sm font-extrabold text-[var(--college-on-primary)] dark:text-[var(--college-on-primary-dark)] shadow-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)] cursor-pointer"
              >
                <i className="ti ti-user-search text-base" aria-hidden="true" />
                {status === "DECLINED"
                  ? "Select Another Adviser"
                  : "Select Adviser"}
              </Link>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-xs text-[var(--color-text-secondary)] flex items-center gap-2.5">
              <i className="ti ti-info-circle text-base text-[var(--color-text-muted)] shrink-0" />
              <span>
                Your research group leader manages adviser selection. You will
                see the request status and timeline here once submitted.
              </span>
            </div>
          )}
        </div>
      </section>

      {/* 3. Adviser Request History */}
      <AdviserRequestHistory
        history={milestone.requestHistory || []}
        onViewProfile={handleOpenProfile}
      />

      {/* Faculty Profile Modal */}
      <AdviserProfileModal
        adviser={selectedProfile}
        isOpen={profileOpen}
        onClose={() => {
          setProfileOpen(false);
          setSelectedProfile(null);
        }}
        canRequest={false}
      />

      {/* Withdrawal Confirmation Dialog */}
      <WithdrawAdviserRequestModal
        isOpen={withdrawModalOpen}
        onClose={() => setWithdrawModalOpen(false)}
        onConfirm={handleWithdraw}
        adviserName={adviserName || "the faculty member"}
        isSubmitting={withdrawing}
      />
    </div>
  );
}

export function MilestoneDetailsWorkspace({
  backHref,
  task,
  project,
  members,
  adviser,
  isLeader,
  file,
  note,
  message,
  submitting,
  starting,
  onFile,
  onNote,
  noteDisabled,
  noteStatus,
  draftNeedsReview,
  readOnly = false,
  onStart,
  onSubmitUpload,
  onSubmitDocument,
  onOpenSigned,
}: any) {
  const [submissionMode, setSubmissionMode] = useState<
    "choose" | "documents" | "upload"
  >("choose");
  const [selectedOptionKey, setSelectedOptionKey] = useState<string | null>(
    null,
  );
  const [documentSubmissionKey, setDocumentSubmissionKey] =
    useState<StableSubmissionKey | null>(null);
  const [confirmation, setConfirmation] = useState<
    "documents" | "upload" | null
  >(null);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  useEffect(() => {
    setSubmissionMode("choose");
    setSelectedOptionKey(null);
    setDocumentSubmissionKey(null);
    setConfirmation(null);
    setSubmissionError(null);
  }, [task.id]);

  const currentSequence =
    project?.workflowInstance?.currentStage?.sequence || 0;
  const status = taskDisplayStatus(task, currentSequence);
  const { data: gradeInfo } = useSubmissionGrade(
    task.submission?.id,
    task.submission?.documentVersionId,
  );
  const awaitingGrade = gradeInfo?.maxPoints != null &&
    (gradeInfo.grade?.releasedScore == null || !gradeInfo.grade.releasedAt);
  const canLoadSubmissionOptions =
    Boolean(project) &&
    !task.previewOnly &&
    !task.locked &&
    !task.milestoneOnly &&
    !task.noDocumentRequired;
  const submissionOptionsQuery = useQuery({
    queryKey: ["task-submission-options", project?.id, task.id],
    queryFn: () =>
      apiClient.get<TaskSubmissionOptionsResponse>(
        `/api/workflows/tasks/${task.id}/submission-options?researchId=${encodeURIComponent(project.id)}`,
      ),
    enabled: canLoadSubmissionOptions,
    retry: 1,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const submissionOptions =
    submissionOptionsQuery.data?.options || EMPTY_SUBMISSION_OPTIONS;
  const selectedOption = submissionOptions.find(
    (option) => submissionOptionKey(option) === selectedOptionKey,
  );
  const canSubmit =
    canLoadSubmissionOptions &&
    submissionOptionsQuery.data?.availability.canSubmit === true;
  const canCreateInDocuments = /DOC|DOCX|HTML|TXT/i.test(
    task.allowedFileTypes || "",
  );
  const allowedFileTypes =
    submissionOptionsQuery.data?.task.allowedFileTypes || [];
  const uploadFileTypes = directUploadFileTypes(allowedFileTypes);
  const uploadAccept = allowedUploadExtensions(uploadFileTypes).join(",");
  const canUpload = canSubmit && uploadFileTypes.length > 0;
  const workflowProjectionQuery = useQuery({
    queryKey: ["student-manuscript-workflow", project?.id],
    queryFn: () =>
      apiClient.get<{ milestones: any[]; activity: any[] }>(
        `/api/research/${project.id}/manuscript-workflow`,
      ),
    enabled: Boolean(project?.id),
  });
  const milestoneProgress = workflowProjectionQuery.data?.milestones?.find(
    (milestone: any) => milestone.id === task.stage.id,
  );

  useEffect(() => {
    if (
      selectedOptionKey &&
      !submissionOptions.some(
        (option) => submissionOptionKey(option) === selectedOptionKey,
      )
    ) {
      setSelectedOptionKey(null);
      setDocumentSubmissionKey(null);
    }
  }, [selectedOptionKey, submissionOptions]);

  const chooseDocumentOption = (option: TaskSubmissionOption) => {
    const scope = submissionOptionKey(option);
    setSelectedOptionKey(scope);
    setDocumentSubmissionKey((current) =>
      resolveStableSubmissionKey(current, scope),
    );
    setSubmissionError(null);
  };

  const confirmDocumentSubmission = async () => {
    if (!selectedOption || !documentSubmissionKey || submitting) return;
    setSubmissionError(null);
    try {
      await onSubmitDocument(selectedOption, documentSubmissionKey.value);
      setConfirmation(null);
    } catch (error: any) {
      setSubmissionError(error?.message || "Unable to submit this document.");
    }
  };

  const openUploadConfirmation = () => {
    if (!file) return;
    const compatibility = uploadFileCompatibility(file.name, uploadFileTypes);
    if (!compatibility.compatible) {
      setSubmissionError(compatibility.message);
      return;
    }
    setSubmissionError(null);
    setConfirmation("upload");
  };

  const confirmUploadSubmission = async () => {
    if (!file || submitting) return;
    setSubmissionError(null);
    try {
      await onSubmitUpload();
      setConfirmation(null);
    } catch (error: any) {
      setSubmissionError(error?.message || "Unable to submit this file.");
    }
  };
  const parsedDue = task.stage?.targetCompletionDate ? new Date(task.stage.targetCompletionDate) : null;
  const dueDate = parsedDue && Number.isFinite(parsedDue.getTime()) ? parsedDue : null;
  const isDone = ["APPROVED", "COMPLETED"].includes(status);
  const dueDays = dueDate ? calendarDaysUntil(dueDate, Date.now()) : null;
  const dueTone = !dueDate || isDone || dueDays === null ? null : dueDays < 0 ? "overdue" : dueDays <= 7 ? "soon" : null;
  return (
    <div className="task-details-workspace td-academic-workspace">
      <header data-tour="task-details" className="td-header">
        <nav
          aria-label="Breadcrumb"
          className="text-xs font-semibold text-[var(--color-text-secondary)]"
        >
          <Link
            to={backHref}
            className="hover:text-[var(--color-primary)]"
          >
            Tasks &amp; Milestones
          </Link>
          <span className="mx-2" aria-hidden="true">
            /
          </span>
          <span aria-current="page">{task.title}</span>
        </nav>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-extrabold uppercase tracking-wider text-[var(--color-primary)]">
              Milestone {task.stage.sequence}
            </p>
            <h1
              id="task-details-title"
              className="mt-1 break-words text-2xl font-bold leading-tight text-[var(--color-text-primary)] sm:text-3xl"
            >
              {task.title}
            </h1>
            <p className="mt-2 text-base text-[var(--color-text-secondary)]">
              {task.stage.topic?.title ||
                project?.workflowInstance?.workflow?.name ||
                "Research workflow"}
            </p>
            <p className={`td-due ${dueTone ? `td-due--${dueTone}` : ""}`}>
              <i className="ti ti-clock" aria-hidden="true" />
              {formatTaskDeadline(task)}
              {dueDate && !isDone && ` · ${dueDays! < 0 ? `${Math.abs(dueDays!)} ${Math.abs(dueDays!) === 1 ? "day" : "days"} overdue` : relativeDays(dueDate, Date.now())}`}
            </p>
          </div>
          <div className="td-status-group">
            <p className="td-status" data-guide="task-status" data-status={status}>
              {status.replace(/_/g, " ")}
            </p>
            {awaitingGrade && <p className="td-status" data-status="AWAITING_GRADE">Awaiting grade</p>}
          </div>
        </div>
      </header>

      {message && (
        <div
          className="task-submission-feedback"
          role="status"
        >
          {message}
        </div>
      )}

      <div className="td-layout">
        <article className="td-document" aria-label="Milestone task workspace">
          <section className="td-instructions" data-guide="task-instructions">
            <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
              Professor instructions
            </h2>
            {task.stage.description &&
              task.stage.description !== task.instructions && (
                <p className="mt-3 whitespace-pre-wrap text-base leading-6 text-[var(--color-text-secondary)]">
                  {task.stage.description}
                </p>
              )}
            {task.instructions ? (
              <p className="mt-3 whitespace-pre-wrap border-t border-[var(--color-border)] pt-4 text-base leading-6 text-[var(--color-text-primary)]">
                {task.instructions}
              </p>
            ) : (
              <p className="mt-3 text-base text-[var(--color-text-secondary)]">
                No additional instructions were provided for this milestone.
              </p>
            )}
          </section>
          {!task.milestoneOnly && <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
            <SubmissionNote value={note} onChange={onNote} disabled={noteDisabled} />
            {noteStatus}
            {readOnly && <p className="mt-3 text-sm text-[var(--color-text-secondary)]">You can prepare this note offline. Reconnect to review the current requirement and submit.</p>}
          </section>}
          <div className="td-action-area" data-guide={task.previewOnly || task.isTitleProposal || task.locked || task.isAdviserMilestone || task.milestoneOnly || task.noDocumentRequired || !submissionOptionsQuery.isPending ? "task-action-info" : undefined}>
          {task.previewOnly ? (
            <WorkflowStartPanel workflowId={task.stage.workflowId} locked={task.locked} message={task.conditionMessage} />
          ) : task.isTitleProposal ? (
            <TitleProposalPanel key={task.stage.id} stageId={task.stage.id} count={task.stage.titleProposalCount || 3} researchId={project?.id} workflowId={task.stage.workflowId} canSubmit={!project || isLeader} locked={task.locked} />

          ) : task.locked ? (
            <Notice text={task.conditionMessage || "This milestone is visible to your group, but submission opens when the preceding milestone is completed."} />
          ) : task.isAdviserMilestone ? (
            <AdviserMilestoneAction
              task={task}
              project={project}
              isLeader={isLeader}
            />
          ) : task.milestoneOnly ? (
            <section className="rounded-2xl border border-[var(--color-primary)]/30 bg-[var(--color-primary-light)]/30 p-5">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
                Ready to work on this milestone?
              </h2>
              <p className="mt-2 text-base leading-6 text-[var(--color-text-secondary)]">
                {task.requiresDocument === false
                  ? "This milestone does not require a file. Start it to review and follow the professor's instructions."
                  : "Start the task to choose between creating a document in the workspace or uploading a finished file."}
              </p>
              <button
                onClick={onStart}
                disabled={readOnly || starting}
                className="mt-4 w-full rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] px-5 py-3 text-sm font-extrabold text-white shadow-sm transition disabled:opacity-50 cursor-pointer"
              >
                <i
                  className={`ti ${starting ? "ti-loader-2 animate-spin" : "ti-player-play"} mr-2`}
                />
                {starting ? "Starting task…" : "Start Task"}
              </button>
            </section>
          ) : task.noDocumentRequired ? (
            <Notice text="Task started. No document is required for this milestone. Follow the professor’s instructions; completion is handled through the milestone workflow." />
          ) : submissionOptionsQuery.isPending ? (
            <section
              className="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-sm text-[var(--color-text-secondary)]"
              aria-live="polite"
            >
              <i className="ti ti-loader-2 animate-spin text-lg text-[var(--color-primary)]" />
              Checking the latest submission availability and eligible
              documents…
            </section>
          ) : submissionOptionsQuery.isError ? (
            <section
              className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"
              role="alert"
            >
              <p className="font-semibold">
                {submissionOptionsQuery.error?.message ||
                  "Submission options could not be loaded."}
              </p>
              <button
                type="button"
                onClick={() => submissionOptionsQuery.refetch()}
                className="mt-2 font-bold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)]"
              >
                Retry
              </button>
            </section>
          ) : !submissionOptionsQuery.data?.availability.canSubmit ? (
            <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-bold">Submission is not currently available</p>
              <p className="mt-1 text-base leading-5">
                {submissionOptionsQuery.data?.availability.reasons[0]
                  ?.message ||
                  "The current task state does not allow another submission."}
              </p>
            </section>
          ) : submissionMode === "choose" ? (
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
              <h2 className="text-lg font-extrabold text-[var(--color-text-primary)]">
                How would you like to submit?
              </h2>
              <p className="mt-1 text-base leading-5 text-[var(--color-text-secondary)] sm:text-base">
                Eligibility is checked against the active project, milestone,
                required file formats, and current review state.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSubmissionMode("documents")}
                  disabled={!submissionOptions.length}
                  data-guide={submissionOptions.length ? "task-documents-method" : undefined}
                  aria-describedby={
                    !submissionOptions.length
                      ? "no-document-options"
                      : undefined
                  }
                  className="rounded-xl border-2 border-[var(--color-primary)] bg-[var(--color-surface)] p-5 text-left transition hover:bg-[var(--color-primary-light)]/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)] disabled:cursor-not-allowed disabled:border-[var(--color-border)] disabled:opacity-60"
                >
                  <i className="ti ti-folders text-2xl text-[var(--color-primary)]" />
                  <span className="mt-3 block font-extrabold text-[var(--color-text-primary)]">
                    Choose from Documents
                  </span>
                  <span className="mt-1 block text-sm leading-5 text-[var(--color-text-secondary)]">
                    {submissionOptions.length
                      ? `${submissionOptions.length} eligible document option${submissionOptions.length === 1 ? "" : "s"}`
                      : "No eligible project document is available right now."}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSubmissionMode("upload")}
                  disabled={!canUpload}
                  data-guide={canUpload ? "task-upload-method" : undefined}
                  className="rounded-xl border-2 border-[var(--color-primary)] bg-[var(--color-primary-light)]/20 p-5 text-left transition hover:bg-[var(--color-primary-light)]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)] disabled:cursor-not-allowed disabled:border-[var(--color-border)] disabled:opacity-60"
                >
                  <i className="ti ti-upload text-2xl text-[var(--color-primary)]" />
                  <span className="mt-3 block font-extrabold text-[var(--color-text-primary)]">
                    Upload File
                  </span>
                  <span className="mt-1 block text-sm leading-5 text-[var(--color-text-secondary)]">
                    {canUpload
                      ? `Submit an existing ${uploadFileTypes.join(" or ")} file from your device.`
                      : "This task has no format supported by direct upload."}
                  </span>
                </button>
              </div>
              {!submissionOptions.length && (
                <p
                  id="no-document-options"
                  className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-base leading-5 text-[var(--color-text-secondary)]"
                >
                  {submissionOptionsQuery.data?.unavailableOptionReasons[0]
                    ?.message ||
                    "Upload a compatible file, or prepare a working copy in Documents."}
                </p>
              )}
              {canCreateInDocuments && (
                <Link
                  to={`/student/documents?projectId=${encodeURIComponent(project.id)}&milestoneId=${encodeURIComponent(task.stage.id)}&taskId=${encodeURIComponent(task.id)}`}
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[var(--color-primary)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)]"
                >
                  <i className="ti ti-external-link" />
                  Create or manage a working copy in Documents
                </Link>
              )}
            </section>
          ) : submissionMode === "documents" ? (
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
              <SubmissionBackButton
                onClick={() => setSubmissionMode("choose")}
              />
              <h2 data-guide="task-version-choice" className="text-lg font-extrabold text-[var(--color-text-primary)]">
                Choose an exact document version
              </h2>
              <p className="mt-1 text-base leading-5 text-[var(--color-text-secondary)]">
                Only choices approved by the server for this project and task
                are listed. The submitted copy will be frozen for faculty
                review.
              </p>
              <fieldset className="mt-4 space-y-2.5">
                <legend className="sr-only">Eligible document versions</legend>
                {submissionOptions.map((option) => {
                  const optionKey = submissionOptionKey(option);
                  const summary = submissionOptionSummary(option);
                  const selected = selectedOptionKey === optionKey;
                  return (
                    <label
                      key={optionKey}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition focus-within:ring-2 focus-within:ring-[var(--college-focus-ring)] ${
                        selected
                          ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/30"
                          : "border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)]/50"
                      }`}
                    >
                      <input
                        type="radio"
                        name="document-submission-option"
                        value={optionKey}
                        checked={selected}
                        onChange={() => chooseDocumentOption(option)}
                        className="mt-1 h-4 w-4 accent-[var(--color-primary)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[var(--color-text-primary)]">
                            {summary.title}
                          </span>
                          <span className="rounded-full bg-[var(--color-surface-muted)] px-2 py-0.5 text-xs font-bold text-[var(--color-text-secondary)]">
                            {summary.format}
                          </span>
                        </span>
                        <span className="mt-1 block text-xs text-[var(--color-text-secondary)]">
                          {summary.version} · {summary.fileName}
                        </span>
                        {option.kind === "GOOGLE_DOC_PDF_SNAPSHOT" && (
                          <span className="mt-1 block text-xs font-semibold text-[var(--color-primary)]">
                            Live Google Doc · export permission is verified when
                            you submit
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              {submissionError && <SubmissionError message={submissionError} />}
              <Button
                className="submission-action task-submission-review mt-4 w-full"
                size="lg"
                onClick={() => setConfirmation("documents")}
                disabled={readOnly || draftNeedsReview || !selectedOption || !canSubmit || submitting}
              >
                Review document submission
              </Button>
            </section>
          ) : (
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
              <SubmissionBackButton
                onClick={() => setSubmissionMode("choose")}
              />
              <h2 className="text-lg font-extrabold text-[var(--color-text-primary)]">
                {task.submission
                  ? "Upload revised group requirement"
                  : "Upload group requirement"}
              </h2>
              <p className="mt-1 text-base leading-5 text-[var(--color-text-secondary)]">
                The server will verify the file again before creating the
                immutable submission record.
              </p>
              <label data-guide="task-file-choice" className="mt-4 flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed border-[var(--color-border)] p-6 text-center transition hover:border-[var(--color-primary)] focus-within:ring-2 focus-within:ring-[var(--college-focus-ring)]">
                <i className="ti ti-upload text-3xl text-[var(--color-primary)]" />
                <span className="mt-2 break-all text-sm font-bold text-[var(--color-text-primary)]">
                  {file?.name || "Choose requirement file"}
                </span>
                <span className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Accepted: {uploadFileTypes.join(", ")}
                </span>
                <input
                  type="file"
                  accept={uploadAccept || undefined}
                  className="sr-only"
                  onChange={(event) => {
                    onFile(event.target.files?.[0] || null);
                    setSubmissionError(null);
                  }}
                />
              </label>
              {submissionError && <SubmissionError message={submissionError} />}
              <Button
                className="submission-action task-submission-review mt-4 w-full"
                size="lg"
                onClick={openUploadConfirmation}
                disabled={readOnly || draftNeedsReview || !file || submitting || !canUpload}
              >
                Review file submission
              </Button>
            </section>
          )}

          </div>
          {!task.isAdviserMilestone && task.submission && (
            <section className="task-submission-record">
              <h2 data-guide="task-submission-record" className="text-lg font-bold text-[var(--color-text-primary)]">
                Your submission
              </h2>
              <p className="task-submission-next-steps">
                Track this version&apos;s status, submission history, and faculty feedback on this page.
              </p>
              <p className="mt-2 text-base text-slate-700 dark:text-slate-200">
                <strong>Submitted by:</strong>{" "}
                {userName(task.submission.submittedByUser)}
              </p>
              <p className="mt-1 text-base text-slate-500">
                {new Date(task.submission.submittedAt).toLocaleString()} ·{" "}
                {task.submission.document?.title || "Submitted document"}
                {task.submission.documentVersion?.versionNumber
                  ? ` · Version ${task.submission.documentVersion.versionNumber}`
                  : ""}
              </p>
              {task.submission.documentId &&
                task.submission.documentVersionId && (
                  <Link
                    to={`/student/documents?projectId=${encodeURIComponent(task.submission.researchId)}&milestoneId=${encodeURIComponent(task.stage.id)}&taskId=${encodeURIComponent(task.id)}&documentId=${encodeURIComponent(task.submission.documentId)}&versionId=${encodeURIComponent(task.submission.documentVersionId)}`}
                    className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-[var(--color-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)]"
                  >
                    <i className="ti ti-external-link" aria-hidden="true" />
                    Open exact submitted version
                  </Link>
                )}
              {(() => {
                const submittedVersion =
                  task.submission.document?.versions?.find(
                    (version: any) =>
                      version.id === task.submission.documentVersionId,
                  ) || task.submission.document?.versions?.[0];
                const signature = submittedVersion?.signedSignature;
                if (!signature) return null;
                return (
                  <div className="mt-3 flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-base font-extrabold text-emerald-800 dark:text-emerald-200">
                        <i className="ti ti-signature mr-1" />
                        Adviser-signed copy available
                      </p>
                      <p className="mt-1 text-base text-emerald-700 dark:text-emerald-300">
                        Verification: {signature.verificationCode}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenSigned(submittedVersion)}
                      className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white"
                    >
                      View signed PDF
                    </button>
                  </div>
                );
              })()}
              {task.submission.note && (
                <p className="mt-3 whitespace-pre-wrap rounded-xl bg-white dark:bg-white/5 p-3 text-base text-slate-600 dark:text-slate-300">
                  {task.submission.note}
                </p>
              )}
              {task.submission.attempts?.length > 0 && (
                <div className="mt-4 border-t border-blue-200 pt-4 dark:border-blue-900">
                  <h3 className="text-lg font-extrabold uppercase tracking-wider text-slate-500">
                    Submission history
                  </h3>
                  <ol className="mt-3 space-y-2">
                    {task.submission.attempts.map((attempt: any) => (
                      <li
                        key={attempt.id}
                        className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-white/10 dark:bg-white/5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div>
                          <p className="font-bold text-[var(--color-text-primary)]">
                            Attempt {attempt.attemptNumber}
                            {attempt.documentVersion
                              ? ` · Version ${attempt.documentVersion.versionNumber}`
                              : ""}
                          </p>
                          <p className="mt-0.5 text-slate-500">
                            {userName(attempt.submittedByUser)} ·{" "}
                            {new Date(attempt.submittedAt).toLocaleString()}
                          </p>
                          <Link
                            to={`/student/documents?projectId=${encodeURIComponent(task.submission.researchId)}&milestoneId=${encodeURIComponent(task.stage.id)}&taskId=${encodeURIComponent(task.id)}&documentId=${encodeURIComponent(attempt.documentId)}&versionId=${encodeURIComponent(attempt.documentVersionId)}`}
                            className="mt-1 inline-block font-bold text-[var(--color-primary)] hover:underline"
                          >
                            Open exact submitted version
                          </Link>
                        </div>
                        <Tag
                          variant={
                            attempt.status === "APPROVED"
                              ? "success"
                              : attempt.status === "REVISION_REQUIRED" ||
                                  attempt.status === "REJECTED"
                                ? "warn"
                                : "info"
                          }
                        >
                          {attempt.status.replace(/_/g, " ")}
                        </Tag>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </section>
          )}
          {!task.isAdviserMilestone && !task.submission && (
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
              <h2 data-guide="task-submission-record" data-guide-empty="true" className="text-lg font-bold text-[var(--color-text-primary)]">
                Submission history
              </h2>
              <p className="mt-3 text-base text-[var(--color-text-secondary)]">
                No previous submissions. Upload your work or choose an eligible
                document when submission is available.
              </p>
            </section>
          )}
          {!task.isAdviserMilestone && (
            <StudentMilestoneAttachments stageId={task.stage.id} />
          )}
          <AdviserTaskReview required={needsAdviserApproval(task)} submission={task.submission} />
          <FacultyFeedback submission={task.submission} />
          {project?.id && task.submission && <RevisionChecklist projectId={project.id} taskId={task.id} />}
          {task.submission?.documentVersionId && (
            <SubmissionGradePanel
              key={`${task.submission.id}:${task.submission.documentVersionId}`}
              submissionId={task.submission.id}
              versionId={task.submission.documentVersionId}
              researcherTask
            />
          )}
          {task.submission?.documentVersionId && <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5"><SubmissionCommentHistory key={`${task.submission.id}:${task.submission.documentVersionId}`} submission={task.submission} /></section>}
        </article>

        <MilestoneInformationPanel
          task={task}
          project={project}
          members={members}
          adviser={adviser}
          status={status}
          progress={milestoneProgress}
          progressLoading={Boolean(project?.id) && workflowProjectionQuery.isPending}
        />
      </div>

      <SubmissionConfirmation
        mode={confirmation}
        task={task}
        file={file}
        option={selectedOption}
        submitting={submitting}
        error={submissionError}
        onClose={() => {
          if (!submitting) setConfirmation(null);
        }}
        onConfirm={
          confirmation === "documents"
            ? confirmDocumentSubmission
            : confirmUploadSubmission
        }
      />
    </div>
  );
}

type StudentMilestoneAttachment = {
  id: string;
  type: "GUIDE" | "LINK" | "PDF" | "FILE";
  title: string;
  url?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  workflowResource?: {
    id: string;
    fileName?: string | null;
  } | null;
};

function TaskDetailsUnavailable({
  title,
  explanation,
  backHref,
}: {
  title: string;
  explanation: string;
  backHref: string;
}) {
  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-6 lg:p-8">
      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-center shadow-[var(--shadow-card-soft)] sm:p-8">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[var(--color-surface-muted)] text-[var(--color-primary)]">
          <i className="ti ti-file-alert text-2xl" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-bold text-[var(--color-text-primary)]">
          {title}
        </h1>
        <p className="mx-auto mt-2 max-w-lg text-base leading-6 text-[var(--color-text-secondary)]">
          {explanation}
        </p>
        <Link
          to={backHref}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--color-primary-dark)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)]"
        >
          <i className="ti ti-arrow-left" aria-hidden="true" />
          Back to Tasks
        </Link>
      </section>
    </div>
  );
}

function StudentMilestoneAttachments({ stageId }: { stageId: string }) {
  const [notice, setNotice] = useState<string | null>(null);
  const attachmentsQuery = useQuery({
    queryKey: ["milestone-attachments", stageId],
    queryFn: () =>
      apiClient.get<{ attachments: StudentMilestoneAttachment[] }>(
        `/api/workflows/stages/${stageId}/attachments`,
      ),
  });
  const attachments = attachmentsQuery.data?.attachments || [];
  if (attachmentsQuery.isSuccess && !attachments.length) return null;

  const openAttachment = async (attachment: StudentMilestoneAttachment) => {
    setNotice(null);
    if (attachment.type === "LINK" && attachment.url) {
      window.open(attachment.url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const endpoint =
        attachment.type === "GUIDE" && attachment.workflowResource
          ? `/api/workflows/resources/${attachment.workflowResource.id}/file`
          : `/api/workflows/stage-attachments/${attachment.id}/file`;
      const blob = await apiClient.file(endpoint);
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error: any) {
      setNotice(error?.message || "The attachment could not be opened.");
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
            Guides and attachments
          </h2>
          <p className="mt-1 text-base text-[var(--color-text-secondary)]">
            Materials attached by faculty to this milestone.
          </p>
        </div>
        {attachments.length > 0 && (
          <span className="rounded-full bg-[var(--color-surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--color-text-secondary)]">
            {attachments.length}
          </span>
        )}
      </div>

      {attachmentsQuery.isPending ? (
        <div
          className="mt-4 flex items-center gap-2 text-sm text-[var(--color-text-secondary)]"
          role="status"
        >
          <i className="ti ti-loader-2 animate-spin text-[var(--color-primary)]" />
          Loading milestone materials...
        </div>
      ) : attachmentsQuery.isError ? (
        <div
          className="mt-4 text-sm text-rose-700 dark:text-rose-300"
          role="alert"
        >
          Milestone materials could not be loaded.{" "}
          <button
            type="button"
            onClick={() => attachmentsQuery.refetch()}
            className="font-semibold underline"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="mt-4 divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)]">
          {attachments.map((attachment) => {
            const fileName =
              attachment.workflowResource?.fileName || attachment.fileName;
            const icon =
              attachment.type === "LINK"
                ? "ti-link"
                : attachment.type === "GUIDE"
                  ? "ti-books"
                  : attachment.type === "PDF"
                    ? "ti-file-type-pdf"
                    : "ti-paperclip";
            return (
              <button
                key={attachment.id}
                type="button"
                onClick={() => void openAttachment(attachment)}
                className="flex w-full items-center gap-3 p-3 text-left transition first:rounded-t-xl last:rounded-b-xl hover:bg-[var(--color-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--college-focus-ring)]"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)]">
                  <i className={`ti ${icon} text-xl`} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-[var(--color-text-primary)]">
                    {attachment.title}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-[var(--color-text-secondary)]">
                    {fileName || attachment.url || attachment.type}
                  </span>
                </span>
                <i
                  className="ti ti-external-link shrink-0 text-[var(--color-text-secondary)]"
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>
      )}
      {notice && (
        <p
          className="mt-3 text-base font-semibold text-rose-700 dark:text-rose-300"
          role="alert"
        >
          {notice}
        </p>
      )}
    </section>
  );
}

function FacultyFeedback({ submission }: { submission: any }) {
  const attemptFeedback = (submission?.attempts || []).filter(
    (attempt: any) => attempt.reviewNote?.trim(),
  );
  const hasCurrentFeedback =
    submission?.reviewNote?.trim() &&
    !attemptFeedback.some(
      (attempt: any) => attempt.reviewNote === submission.reviewNote,
    );

  if (!hasCurrentFeedback && !attemptFeedback.length) return null;

  return (
    <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)] sm:p-6">
      <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
        Faculty feedback
      </h2>
      {hasCurrentFeedback && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="whitespace-pre-wrap">{submission.reviewNote}</p>
          {submission.reviewedAt && (
            <p className="mt-2 text-base opacity-75">
              Reviewed {new Date(submission.reviewedAt).toLocaleString()}
            </p>
          )}
        </div>
      )}
      {attemptFeedback.length > 0 && (
        <ol className="mt-4 space-y-3">
          {attemptFeedback.map((attempt: any) => (
            <li
              key={attempt.id}
              className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-base font-semibold text-[var(--color-text-primary)]">
                  Attempt {attempt.attemptNumber}
                  {attempt.documentVersion?.versionNumber
                    ? ` · Version ${attempt.documentVersion.versionNumber}`
                    : ""}
                </p>
                <Tag
                  variant={attempt.status === "APPROVED" ? "success" : "warn"}
                >
                  {attempt.status.replace(/_/g, " ")}
                </Tag>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-base leading-6 text-[var(--color-text-secondary)]">
                {attempt.reviewNote}
              </p>
              {attempt.reviewedAt && (
                <p className="mt-2 text-base text-[var(--color-text-secondary)]">
                  {new Date(attempt.reviewedAt).toLocaleString()}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function MilestoneInformationPanel({
  task,
  project,
  members,
  adviser,
  status,
  progress,
  progressLoading,
}: any) {
  const formats =
    task.requiresDocument === false
      ? "No document required"
      : task.milestoneOnly
        ? "PDF, DOCX after starting"
        : task.allowedFileTypes || "Not configured";
  const progressMeaningful =
    progress && Number(progress.totalRequirements || 0) > 0;

  return (
    <aside className="td-context" aria-label="Milestone information">
      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)]">
        <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
          Milestone information
        </h2>
        <dl className="mt-4 divide-y divide-[var(--color-border)]">
          <InformationRow
            icon="ti-calendar-due"
            label="Deadline"
            value={formatTaskDeadline(task)}
          />
          <InformationRow
            icon="ti-checklist"
            label="Requirement"
            value={[task.isRequired === false ? "Optional" : "Required", needsAdviserApproval(task) ? "adviser approval needed" : null].filter(Boolean).join(", ")}
          />
          <InformationRow
            icon="ti-file-type-pdf"
            label="Accepted formats"
            value={formats}
          />
          <InformationRow
            icon="ti-user-shield"
            label="Adviser"
            value={adviser ? memberName(adviser) : "No adviser assigned"}
          />
        </dl>
      </section>

      <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)]">
        <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
          Milestone progress
        </h2>
        {progressLoading ? (
          <p className="mt-3 text-base text-[var(--color-text-secondary)]">
            Loading progress...
          </p>
        ) : progressMeaningful ? (
          <>
            <div
              className="mt-4 h-2 overflow-hidden rounded-full bg-[var(--color-surface-muted)]"
              role="progressbar"
              aria-label="Milestone requirements progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.max(0, Math.min(100, progress.completionPercent))}
            >
              <div
                className="h-full rounded-full bg-[var(--color-primary)]"
                style={{
                  width: `${Math.max(0, Math.min(100, progress.completionPercent))}%`,
                }}
              />
            </div>
            <p className="mt-2 text-base text-[var(--color-text-secondary)]">
              {progress.completedRequirements} of {progress.totalRequirements}{" "}
              requirements complete ({progress.completionPercent}%)
            </p>
          </>
        ) : (
          <p className="mt-3 text-base text-[var(--color-text-secondary)]">
            Progress will appear when this milestone has configured
            requirements.
          </p>
        )}
      </section>
      {project?.participationMode !== "SOLO" && <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-card-soft)]">
        <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
          Research group
        </h2>
        <p className="mt-1 text-base font-semibold text-[var(--color-primary)]">
          {project?.groupName || project?.title || "No project linked to this workflow"}
        </p>
        <p className="mt-1 text-base text-[var(--color-text-secondary)]">
          {members.length} active member{members.length === 1 ? "" : "s"}
        </p>
        {members.length > 0 && (
          <ul className="mt-4 space-y-2">
            {members.map((member: any) => (
              <li
                key={member.id}
                className="flex items-center gap-2 text-sm text-[var(--color-text-primary)]"
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--color-surface-muted)] text-[var(--color-primary)]">
                  <i className="ti ti-user text-sm" aria-hidden="true" />
                </span>
                <span className="min-w-0 truncate">{memberName(member)}</span>
                {member.projectRole === "LEADER" && (
                  <span className="ml-auto text-xs font-bold uppercase text-[var(--color-text-secondary)]">
                    Leader
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>}

    </aside>
  );
}

function InformationRow({
  icon,
  label,
  value,
}: {
  icon: string;
  label: string;
  value: string;
}) {
  return (
    <div className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <i
        className={`ti ${icon} mt-0.5 text-lg text-[var(--color-primary)]`}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <dt className="text-xs font-bold uppercase tracking-wide text-[var(--color-text-secondary)]">
          {label}
        </dt>
        <dd className="mt-0.5 break-words text-sm font-semibold text-[var(--color-text-primary)]">
          {value}
        </dd>
      </div>
    </div>
  );
}

function SubmissionBackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-4 inline-flex items-center gap-1 text-sm font-bold text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)]"
    >
      <i className="ti ti-arrow-left" />
      Choose another method
    </button>
  );
}

function SubmissionNote({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="mt-4">
      <label
        htmlFor="task-submission-note"
        className="text-sm font-bold text-[var(--color-text-primary)]"
      >
        Note for faculty <span className="font-normal">(optional)</span>
      </label>
      <textarea
        id="task-submission-note"
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={3}
        maxLength={2000}
        placeholder="Add context for the professor and adviser"
        className="mt-2 w-full resize-none rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-base text-[var(--color-text-primary)] outline-none focus:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--college-focus-ring)] sm:text-base"
      />
    </div>
  );
}

function SubmissionError({ message }: { message: string }) {
  return (
    <p
      className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-base font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"
      role="alert"
    >
      {message}
    </p>
  );
}

function SubmissionConfirmation({
  mode,
  task,
  file,
  option,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  mode: "documents" | "upload" | null;
  task: any;
  file: File | null;
  option?: TaskSubmissionOption;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const optionSummary = option ? submissionOptionSummary(option) : null;
  const uploadSummary = file ? uploadSubmissionSummary(file.name) : null;
  const isDocument = mode === "documents";
  return (
    <Modal
      isOpen={Boolean(mode)}
      onClose={onClose}
      title="Confirm submission"
      subtitle="Review the exact item before it is sent for faculty review."
      maxWidth="lg"
      className="task-submission-dialog"
      footer={
        <div className="task-submission-dialog-actions">
          <Button className="task-submission-back" variant="secondary" onClick={onClose} disabled={submitting}>
            Go back
          </Button>
          <Button
            className="submission-action task-submission-confirm"
            onClick={onConfirm}
            isLoading={submitting}
            loadingText="Submitting…"
            aria-describedby="task-submission-confirmation-guidance"
            disabled={isDocument ? !option || !optionSummary : !file}
          >
            Confirm submission
          </Button>
        </div>
      }
    >
      <dl className="task-submission-summary">
        <ConfirmationRow
          label="Document"
          value={
            isDocument
              ? optionSummary?.title || "—"
              : uploadSummary?.title || "—"
          }
        />
        <ConfirmationRow
          label="Version"
          value={
            isDocument
              ? optionSummary?.version || "—"
              : uploadSummary?.version || "—"
          }
        />
        <ConfirmationRow
          label="Format"
          value={
            isDocument
              ? optionSummary?.format || "—"
              : uploadSummary?.format || "—"
          }
        />
        <ConfirmationRow
          label="Destination"
          value={`${task.stage.name} · ${task.title}`}
        />
      </dl>
      <div className="task-submission-guidance" id="task-submission-confirmation-guidance">
        <i className="ti ti-lock mt-0.5 shrink-0 text-base" aria-hidden="true" />
        <p>
          The submitted version will be frozen for faculty review. Later
          revisions create a new attempt and do not overwrite this submission.
          {option?.kind === "GOOGLE_DOC_PDF_SNAPSHOT" &&
            " Advisio will verify Google Drive access and export the live document as PDF when you confirm."}
        </p>
      </div>
      {submitting && <p className="task-submission-pending" role="status">Submitting your selection. Please keep this page open.</p>}
      {!submitting && (isDocument ? !option || !optionSummary : !file) && (
        <p className="task-submission-selection-help" role="status">
          No {isDocument ? "document version" : "file"} is selected. Choose Go back to select one before confirming.
        </p>
      )}
      {error && <SubmissionError message={error} />}
    </Modal>
  );
}

function ConfirmationRow({ label, value }: { label: string; value: string }) {
  // Keep the extension with the last few filename characters while the rest
  // can wrap at spaces/separators (or within an unusually long filename).
  const filenameEnding = label === "Document"
    ? value.match(/.{1,8}\.[a-zA-Z0-9]{1,10}$/u)?.[0]
    : undefined;
  const filenameStart = filenameEnding ? value.slice(0, -filenameEnding.length) : value;
  return (
    <div className="task-submission-summary-row" data-field={label.toLowerCase()}>
      <dt>
        {label}
      </dt>
      <dd title={value}>
        {label === "Document" ? (
          <>
            {filenameStart.split(/(?<=[ _-])/u).map((part, index) => (
              <span key={index}>{part}<wbr /></span>
            ))}
            {filenameEnding && <span className="task-submission-filename-ending">{filenameEnding}</span>}
          </>
        ) : value}
      </dd>
    </div>
  );
}

function Summary({
  label,
  value,
  icon,
}: {
  label: string;
  value: number;
  icon: string;
}) {
  return (
    <div className="flex items-center gap-3.5 rounded-2xl border border-[#DDE3E8] dark:border-white/10 bg-white dark:bg-[var(--color-surface)] p-5 shadow-xs transition hover:shadow-sm">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0B3A53]/10 text-[#0B3A53] dark:text-[#C9A227]">
        <i className={`ti ${icon} text-xl`} />
      </span>
      <div>
        <p className="text-base font-semibold text-slate-500 dark:text-slate-400">
          {label}
        </p>
        <p className="text-xl sm:text-2xl font-black text-[var(--color-text-primary)] mt-0.5 tracking-tight">
          {value}
        </p>
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border-2 border-dashed border-[#DDE3E8] dark:border-white/10 bg-white/60 dark:bg-[var(--color-surface)]/60 p-10 text-center flex flex-col items-center justify-center gap-2">
      <i className="ti ti-checklist text-4xl text-slate-300 dark:text-slate-600 mb-1" />
      <p className="font-extrabold text-[var(--color-text-primary)]" data-guide="task-empty">
        No milestones deployed yet
      </p>
      <p className="text-base text-slate-500 dark:text-slate-400 max-w-sm">
        {text}
      </p>
    </div>
  );
}

function Info({
  icon,
  label,
  value,
}: {
  icon: string;
  label: string;
  value: string;
}) {
  return (
    <div className="rt-info">
      <p className="rt-info-label">
        <i className={`ti ${icon}`} aria-hidden="true" />
        {label}
      </p>
      <p className="rt-info-value">
        {value}
      </p>
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 text-sm font-semibold text-[var(--color-text-secondary)]">
      <i className="ti ti-info-circle mt-0.5 shrink-0 text-base text-[var(--color-primary)]" />
      <span>{text}</span>
    </div>
  );
}
