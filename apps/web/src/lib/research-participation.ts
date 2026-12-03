export type ResearchParticipation = {
  participationMode?: "SOLO" | "GROUP" | null;
};

export function isSoloResearch(project?: ResearchParticipation | null) {
  return project?.participationMode === "SOLO";
}

export function researchPeopleLabel(project: ResearchParticipation, count: number, leader: string) {
  return isSoloResearch(project) ? `Researcher: ${leader}` : `${count} ${count === 1 ? "member" : "members"} · Leader: ${leader}`;
}

export function researchMessageLabel(project: ResearchParticipation) {
  return isSoloResearch(project) ? "Message researcher" : "Message group";
}

export function researchProjectLabel(project: ResearchParticipation & { title?: string | null; groupName?: string | null }) {
  const title = project.title?.trim();
  return isSoloResearch(project)
    ? title || "Solo research project"
    : project.groupName?.trim() || title || "Untitled research project";
}
