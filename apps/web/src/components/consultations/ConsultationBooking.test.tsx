// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsultationBooking } from "./ConsultationBooking";
import type { ConsultationProject } from "./ConsultationMeetingForm";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ apiClient: api }));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({ user: { id: "student", college: { id: "college" } } }),
}));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ isOpen, children }: any) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));

const solo: ConsultationProject = {
  id: "solo",
  title: "  ",
  groupName: null,
  participationMode: "SOLO",
};
let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
};
const dialog = () => host.querySelector('[role="dialog"]')!;
function button(text: string) {
  const result = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.querySelector(".sr-only")?.textContent === text,
  );
  if (!result) throw new Error(`Button missing: ${text}`);
  return result;
}
function field(text: string) {
  const label = [...host.querySelectorAll("label")].find((element) =>
    element.textContent?.trim().startsWith(text),
  );
  if (!label) throw new Error(`Field missing: ${text}`);
  return label.querySelector<HTMLInputElement | HTMLSelectElement>(
    "input, select",
  )!;
}
async function change(
  element: HTMLInputElement | HTMLSelectElement,
  value: string,
) {
  await act(async () => {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
  await settle();
}
async function mount(
  projects: ConsultationProject[] = [solo],
  projectId?: string,
) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ConsultationBooking projects={projects} projectId={projectId} />
      </QueryClientProvider>,
    ),
  );
  await act(async () =>
    button("Book session Book a Consultation Session").click(),
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get
    .mockReset()
    .mockImplementation(async (path: string) =>
      path.endsWith("recipients")
        ? {
            recipients: [
              { id: "adviser", name: "Assigned Adviser", roles: ["ADVISER"] },
            ],
          }
        : { slots: [] },
    );
  api.post.mockReset().mockResolvedValue({});
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("researcher consultation booking", () => {
  it("disables both suggested and custom time selection when today's consultation hours have ended", async () => {
    vi.spyOn(Date, "now").mockReturnValue(+new Date("2098-12-03T09:00:00Z"));
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    expect(field("Available start time").disabled).toBe(true);
    expect(dialog().textContent).toContain(
      "No consultation times remain today",
    );
    expect(dialog().textContent).toContain("Please choose another date");
    expect(dialog().textContent).not.toContain("Request another time");
    expect(button("Send request").disabled).toBe(true);
    expect(
      api.get.mock.calls.every(
        ([path]) => path !== "/api/consultations/availability",
      ),
    ).toBe(true);
    await change(field("Preferred date"), "2098-12-04");
    expect(dialog().textContent).not.toContain(
      "No consultation times remain today",
    );
    expect(button("Request another time")).toBeDefined();
  });

  it("accounts for duration when there is too little time left, and reopens shorter sessions", async () => {
    vi.spyOn(Date, "now").mockReturnValue(+new Date("2098-12-03T07:15:00Z"));
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    expect(dialog().textContent).toContain(
      "60-minute session ending by 4:00 PM",
    );
    await change(field("Duration"), "30");
    expect(dialog().textContent).not.toContain(
      "No consultation times remain today",
    );
    expect(button("Request another time")).toBeDefined();
  });

  it("prevents a custom session that extends past 4 PM", async () => {
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    await act(async () => button("Request another time").click());
    await change(field("Preferred start time"), "15:30");
    expect(button("Send request").disabled).toBe(true);
    expect(dialog().textContent).toContain("Choose an earlier start time");
    await change(field("Preferred start time"), "15:00");
    expect(button("Send request").disabled).toBe(false);
  });
  it("books an unnamed solo project without choosing a group, including when there are no suggested slots", async () => {
    await mount();
    expect(dialog().textContent).toContain("Solo research project");
    expect(dialog().textContent).not.toContain("Choose a group");
    expect(field("Consultation type").value).toBe("GOOGLE_MEET");
    expect(field("Assigned adviser").value).toBe("adviser");
    await change(field("Discussion topic"), "Review architecture proposal");
    await change(field("Preferred date"), "2098-12-03");
    expect(api.get).toHaveBeenCalledWith("/api/consultations/availability", {
      params: {
        researchId: "solo",
        adviserId: "adviser",
        date: "2098-12-03",
        duration: 60,
      },
    });
    expect(dialog().textContent).toContain("No suggested openings");
    expect(field("Available start time").disabled).toBe(true);
    await act(async () => button("Request another time").click());
    await change(field("Preferred start time"), "10:30");
    expect(button("Send request").disabled).toBe(false);
    await act(async () =>
      dialog()
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    await settle();
    expect(api.post).toHaveBeenCalledWith(
      "/api/consultations",
      expect.objectContaining({
        researchId: "solo",
        adviserId: "adviser",
        scheduledStart: "2098-12-03T02:30:00.000Z",
        scheduledEnd: "2098-12-03T03:30:00.000Z",
      }),
    );
    expect(host.textContent).toContain("Awaiting adviser approval");
  });

  it("shows readable project choices and clears the chosen time when switching projects", async () => {
    const group: ConsultationProject = {
      id: "group",
      title: "Group title",
      groupName: "Team A",
      participationMode: "GROUP",
    };
    await mount([solo, group], "group");
    const projects = field("Research project") as HTMLSelectElement;
    expect([...projects.options].map(({ text }) => text)).toEqual([
      "Choose a research project",
      "Solo research project",
      "Team A",
    ]);
    await change(field("Preferred date"), "2098-12-03");
    await act(async () => button("Request another time").click());
    await change(field("Preferred start time"), "11:00");
    await change(projects, "solo");
    expect(dialog().textContent).not.toContain("Preferred start time");
    expect(button("Send request").disabled).toBe(true);
    expect(api.get).toHaveBeenLastCalledWith(
      "/api/consultations/availability",
      expect.objectContaining({
        params: expect.objectContaining({ researchId: "solo" }),
      }),
    );
  });

  it("uses a suggested slot and invalidates it when duration changes", async () => {
    api.get.mockImplementation(async (path: string) =>
      path.endsWith("recipients")
        ? {
            recipients: [
              { id: "adviser", name: "Assigned Adviser", roles: [] },
            ],
          }
        : { slots: ["2098-12-03T02:00:00.000Z"] },
    );
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    await change(field("Available start time"), "2098-12-03T02:00:00.000Z");
    expect(button("Send request").disabled).toBe(false);
    await change(field("Duration"), "30");
    expect(field("Available start time").value).toBe("");
    expect(button("Send request").disabled).toBe(true);
  });

  it("offers retry and custom time after availability fails, and displays booking conflicts", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path.endsWith("recipients"))
        return {
          recipients: [{ id: "adviser", name: "Assigned Adviser", roles: [] }],
        };
      throw new Error("Availability could not be loaded.");
    });
    api.post.mockRejectedValue(
      new Error("This time overlaps another booking."),
    );
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    expect(button("Retry available times")).toBeDefined();
    await act(async () => button("Request another time").click());
    await change(field("Discussion topic"), "Review proposal");
    await change(field("Preferred start time"), "12:00");
    await act(async () =>
      dialog()
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    await settle();
    expect(dialog().textContent).toContain(
      "This time overlaps another booking.",
    );
  });

  it("explains missing adviser assignment and prevents booking", async () => {
    api.get.mockResolvedValue({ recipients: [] });
    await mount();
    await change(field("Preferred date"), "2098-12-03");
    expect(dialog().textContent).toContain(
      "No active adviser is assigned to this project",
    );
    expect(button("Send request").disabled).toBe(true);
    expect(
      api.get.mock.calls.every(
        ([path]) => path !== "/api/consultations/availability",
      ),
    ).toBe(true);
  });

  it("rejects past dates before requesting availability", async () => {
    await mount();
    await change(field("Preferred date"), "2000-01-01");
    expect(dialog().textContent).toContain("Choose today or a future date.");
    expect(button("Send request").disabled).toBe(true);
    expect(
      api.get.mock.calls.every(
        ([path]) => path !== "/api/consultations/availability",
      ),
    ).toBe(true);
  });
});
