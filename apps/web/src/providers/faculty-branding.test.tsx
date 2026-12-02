// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcademicIdentity } from "@/components/layout/AcademicIdentity";
import { ThemeProvider, useTheme } from "./theme-provider";

vi.mock("@/lib/api-client", () => ({ apiClient: { patch: vi.fn().mockResolvedValue({}) } }));

const assignments = {
  coa: { college: { code: "COA", name: "College of Accountancy" }, program: { code: "BSA", name: "Bachelor of Science in Accountancy" } },
  cit: { college: { code: "CIT", name: "College of Information Technology" }, program: { code: "BSIT", name: "Bachelor of Science in Information Technology" } },
};

function Branding({ college, program }: typeof assignments.coa) {
  const { collegeTheme, assignedCollegeTheme } = useTheme();
  return <>
    <AcademicIdentity college={college} program={program} />
    <span data-theme={collegeTheme.key} data-assigned-theme={assignedCollegeTheme.key} />
  </>;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  localStorage.clear();
  localStorage.setItem("advisio_token", "faculty-session");
  localStorage.setItem("advisio_college-theme:active", "bsa");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function renderAssignment(key: keyof typeof assignments, preference = "COLLEGE_PROGRAM") {
  const assignment = assignments[key];
  await act(async () => root.render(
    <ThemeProvider userId="faculty" {...assignment} roles={["ADVISER"]} appearancePreference="LIGHT" colorThemePreference={preference}>
      <Branding {...assignment} />
    </ThemeProvider>,
  ));
}

describe("faculty account and dashboard branding", () => {
  it("updates the shared dropdown identity, college seal, and root theme from COA to CIT and back", async () => {
    for (const key of ["coa", "cit", "coa"] as const) {
      await renderAssignment(key);
      const theme = key === "cit" ? "bsit" : "bsa";
      expect(container.textContent).toContain(assignments[key].college.name);
      expect(container.querySelector("img")?.getAttribute("src")).toBe(`/college-logos/${key}.png`);
      expect(document.documentElement.dataset.collegeTheme).toBe(theme);
      expect(container.querySelector("[data-assigned-theme]")?.getAttribute("data-assigned-theme")).toBe(theme);
      expect(localStorage.getItem("advisio_college-theme:active")).toBe(theme);
    }
  });

  it("uses the authenticated CIT assignment after remount even when the saved branding is COA", async () => {
    await renderAssignment("cit");
    await act(async () => root.unmount());
    localStorage.setItem("advisio_college-theme:active", "bsa");
    root = createRoot(container);
    await renderAssignment("cit");
    expect(container.textContent).toContain("College of Information Technology");
    expect(document.documentElement.dataset.collegeTheme).toBe("bsit");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/college-logos/cit.png");
  });

  it("keeps the college identity correct when a faculty member chooses the default appearance", async () => {
    await renderAssignment("cit", "DEFAULT_ADVISIO");
    expect(document.documentElement.dataset.collegeTheme).toBe("default");
    expect(container.querySelector("[data-assigned-theme]")?.getAttribute("data-assigned-theme")).toBe("bsit");
    expect(container.textContent).toContain("College of Information Technology");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/college-logos/cit.png");
  });
});
