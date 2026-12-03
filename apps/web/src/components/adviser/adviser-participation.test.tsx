import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AdviserProgressWorkspace } from "./AdviserProgressWorkspace";
import { AdviserResearchGroupCard } from "./AdviserResearchGroupCard";

describe("individual and group adviser views", () => {
  it.each(["SOLO", "GROUP"] as const)(
    "uses explicit %s participation even with one researcher",
    (participationMode) => {
      const project = {
        id: "project",
        participationMode,
        groupName: "Team Alpha",
        projectTitle: "Study",
        status: "APPROVED",
        currentStage: "Select adviser",
        progress: 50,
        members: [{}],
        leader: "Jimuel Castro",
        tasks: [],
      };
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <AdviserProgressWorkspace
            advisees={[project]}
            loading={false}
            error={false}
            onRetry={vi.fn()}
            onNavigate={vi.fn()}
          />
        </MemoryRouter>,
      );
      if (participationMode === "SOLO") {
        expect(html).toContain("Individual research");
        expect(html).toContain("Researcher: Jimuel Castro");
        expect(html).toContain("Message researcher");
        expect(html).not.toContain("Message group");
        expect(html).not.toContain("1 members");
      } else {
        expect(html).toContain("Team Alpha");
        expect(html).toContain("1 member · Leader: Jimuel Castro");
        expect(html).toContain("Message group");
        expect(html).not.toContain("Individual research");
      }
      const card = renderToStaticMarkup(
        <MemoryRouter>
          <AdviserResearchGroupCard
            {...project}
            title="Study"
            href="/adviser/advisees/project"
            memberCount={1}
            pendingTasks={0}
          />
        </MemoryRouter>,
      );
      expect(card).toContain(
        participationMode === "SOLO"
          ? "Researcher: Jimuel Castro"
          : "1 member · Leader: Jimuel Castro",
      );
    },
  );
});
