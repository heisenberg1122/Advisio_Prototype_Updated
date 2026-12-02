export type ResearchParticipation = {
  participationMode?: "SOLO" | "GROUP" | null;
};

export function isSoloResearch(project?: ResearchParticipation | null) {
  return project?.participationMode === "SOLO";
}

export function researchProjectLabel(project: ResearchParticipation & { title?: string | null; groupName?: string | null }) {
  const title = project.title?.trim();
  return isSoloResearch(project)
    ? title || "Solo research project"
    : project.groupName?.trim() || title || "Untitled research project";
}
