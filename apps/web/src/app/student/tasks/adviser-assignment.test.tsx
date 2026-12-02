import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/profile/AdviserProfileModal", () => ({
  AdviserProfileModal: () => null,
}));
vi.mock("@/components/workflow/WithdrawAdviserRequestModal", () => ({
  WithdrawAdviserRequestModal: () => null,
}));
import { AdviserMilestoneAction } from "./page";

const previous = {
  id: "old",
  firstName: "Previous",
  lastName: "Adviser",
  email: "old@test.invalid",
};
const replacement = {
  id: "new",
  firstName: "New",
  lastName: "Adviser",
  email: "new@test.invalid",
};
const change = {
  id: "change",
  kind: "ADVISER_WITHDRAWAL",
  status: "PENDING",
  reason: "Unavailable for the upcoming term.",
  adviser: previous,
  replacement: null,
  createdAt: "2026-12-02T02:00:00Z",
};
const history = [
  {
    id: "request",
    status: "ACCEPTED",
    adviser: previous,
    createdAt: "2026-12-01T01:00:00Z",
    respondedAt: "2026-12-01T02:00:00Z",
    assignmentEndedAt: change.createdAt,
    assignmentEndReason: change.reason,
  },
];

function render(milestone: any, isLeader = true) {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AdviserMilestoneAction
            task={{
              adviserMilestone: milestone,
              stage: { id: "stage", workflowId: "workflow" },
            }}
            project={{ id: "project", participationMode: "SOLO" }}
            isLeader={isLeader}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

describe("student adviser milestone after an assignment ends", () => {
  it.each([true, false])(
    "shows the withdrawal reason and coordinator next step to a leader/member (%s)",
    (isLeader) => {
      const html = render(
        {
          status: "AWAITING_REASSIGNMENT",
          adviser: null,
          assignmentChange: change,
          requestHistory: history,
        },
        isLeader,
      );
      expect(html).toContain("Adviser ended assignment");
      expect(html).toContain(change.reason);
      expect(html).toContain("Awaiting Coordinator Reassignment");
      expect(html).toContain(
        "Your coordinator will choose and approve a replacement",
      );
      expect(html).toContain("Assignment ended");
      expect(html).toContain(
        "This adviser previously accepted the request and is no longer assigned",
      );
      expect(html).not.toContain("Select Adviser</a>");
      expect(html).not.toContain("Request Submitted");
      expect(html).not.toContain("View Faculty Profile");
      expect(html).not.toContain("Milestone Completed");
    },
  );

  it("keeps the active assignment approved during a student change review", () => {
    const html = render({
      status: "APPROVED",
      adviser: previous,
      assignmentChange: { ...change, kind: "STUDENT_CHANGE" },
      requestHistory: [],
    });
    expect(html).toContain(
      "Your current adviser stays assigned until the coordinator approves a replacement",
    );
    expect(html).toContain("Official Adviser Assigned");
    expect(html).toContain("Milestone Completed");
    expect(html).not.toContain("Adviser ended assignment");
  });

  it("shows a coordinator-appointed replacement as assigned without claiming that they accepted a request", () => {
    const html = render({
      status: "APPROVED",
      adviser: replacement,
      acceptedAt: "2026-12-02T04:00:00Z",
      assignmentChange: { ...change, status: "APPROVED", replacement },
      requestHistory: history,
    });
    expect(html).toContain("New Adviser is your assigned adviser");
    expect(html).toContain("Assigned:");
    expect(html).not.toContain("New Adviser accepted your adviser request");
    expect(html).toContain("Assignment ended");
  });
});
