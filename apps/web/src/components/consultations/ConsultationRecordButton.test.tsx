// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { ConsultationRecordButton } from "./ConsultationRecordButton";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ apiClient: api }));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({ user: { id: "viewer", college: { id: "college" } } }),
}));
beforeEach(() => { api.get.mockReset(); api.patch.mockReset(); });

it("shows the assigned review and fetches fresh proof after a reload", async () => {
  const start = "2026-07-01T06:04:00Z";
  const end = "2026-07-01T06:32:00Z";
  const overview = {
    title: "Methods review", project: "Group A",
    scheduledStart: "2026-07-01T06:00:00Z", scheduledEnd: "2026-07-01T07:00:00Z",
    reviewers: [],
  };
  const confirmed = {
    ...overview,
    proof: {
      status: "confirmed", reference: "CR-TEST", actualStart: start, actualEnd: end,
      durationMinutes: 28, submittedBy: "Adviser", submittedAt: end,
      confirmedBy: "Researcher", confirmedAt: end,
    },
    canReview: false,
  };
  const details = {
    revision: 2, actualStart: start, actualEnd: end, summary: "Shared research notes",
    nextSteps: "Update the draft", submittedBy: "Adviser", reviewerId: "viewer",
    reviewer: "Researcher", correction: null,
  };
  api.get.mockResolvedValueOnce({
    ...overview, proof: { status: "awaiting_confirmation" }, canReview: true, details,
  }).mockResolvedValueOnce({ ...confirmed, details: null });
  api.patch.mockResolvedValueOnce({ ...confirmed, details });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const button = (label: string) => [...host.querySelectorAll("button")]
    .find((item) => item.querySelector(".sr-only")?.textContent === label);

  try {
    for (const load of [0, 1]) {
      const client = new QueryClient();
      const root = createRoot(host);
      try {
        await act(async () => {
          root.render(<QueryClientProvider client={client}><MemoryRouter>
            <ConsultationRecordButton id="test" status="completed" />
          </MemoryRouter></QueryClientProvider>);
        });
        await act(async () => { button("Consultation record")!.click(); });
        const loaded = load === 0 ? "Confirm record" : "Download proof PDF";
        await vi.waitFor(async () => { await act(async () => {}); expect(button(loaded)).toBeDefined(); });
        if (load === 0) {
          expect(button("Request correction")).toBeDefined();
          await act(async () => { button("Confirm record")!.click(); });
          await vi.waitFor(async () => {
            await act(async () => {});
            expect(button("Download full record PDF")).toBeDefined();
          });
          expect(api.patch).toHaveBeenCalledWith("/api/consultations/test/record", { action: "confirm", revision: 2 });
        } else {
          expect(host.textContent).toContain("28 min");
          expect(host.textContent).not.toContain(details.summary);
          expect(button("Download full record PDF")).toBeUndefined();
          expect(button("Confirm record")).toBeUndefined();
        }
      } finally {
        await act(async () => root.unmount());
        client.clear();
      }
    }
    expect(api.get).toHaveBeenCalledTimes(2);
  } finally {
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("lets faculty submit missing Meet times in Philippine time and shows the pending record", async () => {
  const overview = {
    title: "Methods review", project: "Individual research", facultyHost: "Trixie Quiambao",
    participants: ["Trixie Quiambao", "Jimuel Castro"],
    scheduledStart: "2026-07-01T06:00:00Z", scheduledEnd: "2026-07-01T07:00:00Z",
    reviewers: [{ id: "student", name: "Jimuel Castro" }, { id: "leader", name: "Group leader" }],
    defaultReviewerId: "leader", reviewerKind: "student", actualTimes: null, canReview: false, proof: null, details: null,
  };
  api.get.mockResolvedValue(overview);
  api.patch.mockResolvedValue({ ...overview, reviewers: [], proof: { status: "awaiting_confirmation" },
    details: { revision: 1, actualStart: "2026-07-01T06:04:00.000Z", actualEnd: "2026-07-01T06:32:00.000Z",
      actualTimeSource: "FACULTY_ENTERED", summary: "Reviewed sampling methods", nextSteps: "Revise the draft",
      targetDate: "2026-07-08", submittedBy: "Trixie Quiambao", reviewer: "Group leader", reviewerId: "leader", correction: null } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const button = (label: string) => [...host.querySelectorAll("button")]
    .find((item) => item.querySelector(".sr-only")?.textContent === label);
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><MemoryRouter>
      <ConsultationRecordButton id="test" status="completed" />
    </MemoryRouter></QueryClientProvider>); });
    await act(async () => button("Consultation record")!.click());
    await vi.waitFor(async () => { await act(async () => {}); expect(button("Send record for confirmation")).toBeDefined(); });
    expect(host.textContent).toContain("Awaiting record");
    expect(host.textContent).toContain("Student confirmation");
    expect(host.textContent).toContain("Trixie Quiambao");
    expect(button("Send record for confirmation")!.disabled).toBe(false);
    expect(host.querySelector<HTMLSelectElement>("select")!.value).toBe("leader");
    const fill = (name: string, value: string) => {
      const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    fill("actualStart", "2026-07-01T14:04"); fill("actualEnd", "2026-07-01T14:32");
    fill("summary", "Reviewed sampling methods"); fill("nextSteps", "Revise the draft"); fill("targetDate", "2026-07-08");
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(api.patch).toHaveBeenCalledWith("/api/consultations/test/record", {
      action: "submit", revision: 0, reviewerId: "leader", summary: "Reviewed sampling methods", nextSteps: "Revise the draft",
      actualStart: "2026-07-01T06:04:00.000Z", actualEnd: "2026-07-01T06:32:00.000Z", targetDate: "2026-07-08",
    });
    await vi.waitFor(async () => { await act(async () => {}); expect(host.textContent).toContain("Awaiting student confirmation"); });
    expect(host.textContent).toContain("Faculty-entered time");
    expect(host.textContent).toContain("Reviewed sampling methods");
    expect(host.textContent).toContain("Jul 8, 2026");
    expect(button("Send record for confirmation")).toBeUndefined();
    expect(button("Confirm record")).toBeUndefined();
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove(); vi.unstubAllGlobals();
  }
});
