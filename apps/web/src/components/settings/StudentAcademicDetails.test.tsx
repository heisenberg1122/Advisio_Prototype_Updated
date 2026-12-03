// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import {
  StudentAcademicDetails,
  type AcademicProfile,
} from "./StudentAcademicDetails";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ apiClient: api }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
const details = {
  researchCourse: "Research 2",
  yearLevel: "4th year",
  academicTerm: "Second semester" as const,
  academicYear: "2026-2027",
  section: "IT4A",
  effectiveFrom: null,
};
const enrollment = {
  id: "second",
  workflow: { name: "BSIT Research 2" },
  academicDetails: details,
  status: "ACTIVE",
  academicVerifiedAt: "2026-12-03T10:00:00Z",
  isCurrentAcademic: true,
  correctionRequest: null,
};

async function mount(data: AcademicProfile, userId = "researcher") {
  api.get.mockResolvedValue(data);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StudentAcademicDetails userId={userId} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain("Academic details");
  });
  return {
    host,
    destroy: async () => {
      await act(async () => root.unmount());
      host.remove();
      client.clear();
    },
  };
}

it("shows faculty-verified details and retains Research 1 history in the same year", async () => {
  const view = await mount({
    current: enrollment,
    history: [
      enrollment,
      {
        ...enrollment,
        id: "first",
        isCurrentAcademic: false,
        academicDetails: {
          ...details,
          researchCourse: "Research 1",
          academicTerm: "First semester",
        },
      },
    ],
    selfReport: { yearLevel: "3rd year", section: "OLD", interests: ["AI"] },
  });
  try {
    expect(view.host.textContent).toContain("Verified by faculty");
    expect(view.host.textContent).toContain("4th year");
    expect(view.host.textContent).not.toContain("3rd year");
    expect(view.host.textContent).toContain("Research 1");
    const edit = [...view.host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit interests",
    )!;
    await act(async () => edit.click());
    expect(view.host.querySelectorAll('input[type="text"]')).toHaveLength(0);
    expect(view.host.querySelector("textarea")!.value).toBe("AI");
  } finally {
    await view.destroy();
  }
});

it("saves self-reported year, section and interests through the API", async () => {
  const view = await mount({
    current: null,
    history: [],
    selfReport: { yearLevel: "4th year", section: "IT4A", interests: ["AI"] },
  });
  try {
    await act(async () =>
      [...view.host.querySelectorAll("button")]
        .find((button) => button.textContent === "Add or edit details")!
        .click(),
    );
    await act(async () =>
      view.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(api.patch).toHaveBeenCalledWith("/api/workflows/academics/me", {
      yearLevel: "4th year",
      section: "IT4A",
      interests: ["AI"],
    });
  } finally {
    await view.destroy();
  }
});

it("loads academic data for a second account without reusing the first account cache", async () => {
  const first = await mount(
    {
      current: enrollment,
      history: [enrollment],
      selfReport: { yearLevel: "4th year", section: "IT4A", interests: ["AI"] },
    },
    "first-user",
  );
  await first.destroy();
  const second = await mount(
    {
      current: null,
      history: [],
      selfReport: { yearLevel: "2nd year", section: "B", interests: [] },
    },
    "second-user",
  );
  try {
    expect(second.host.textContent).toContain("2nd year");
    expect(second.host.textContent).not.toContain("Research 2");
  } finally {
    await second.destroy();
  }
});
