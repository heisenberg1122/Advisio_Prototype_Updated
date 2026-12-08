import type { AcademicDetails } from "@research-management/validations";

export const emptyAcademicDetails: AcademicDetails = {
  researchCourse: "",
  yearLevel: "",
  academicTerm: "First semester",
  academicYear: "",
  section: "",
  effectiveFrom: null,
};
export const academicInput =
  "mt-1.5 min-h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-base text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]";
export const academicButton =
  "min-h-11 rounded-xl bg-[var(--color-primary)] px-4 py-2.5 text-base font-bold text-white disabled:opacity-50";

export function AcademicFields({
  value,
  onChange,
  disabled = false,
  shared = false,
}: {
  value: AcademicDetails;
  onChange: (value: AcademicDetails) => void;
  disabled?: boolean;
  shared?: boolean;
}) {
  const field = (
    key: keyof AcademicDetails,
    label: string,
    placeholder?: string,
    type = "text",
  ) => (
    <label className="block text-sm" key={key}>
      {label}
      <input
        className={academicInput}
        type={type}
        value={value[key] || ""}
        disabled={disabled}
        required={
          !["section", "effectiveFrom"].includes(key) &&
          !(shared && key === "yearLevel")
        }
        maxLength={key === "researchCourse" ? 100 : 50}
        placeholder={placeholder}
        onChange={(e) =>
          onChange({
            ...value,
            [key]:
              key === "effectiveFrom" ? e.target.value || null : e.target.value,
          })
        }
      />
    </label>
  );
  return (
    <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
      {field("researchCourse", "Research course", "e.g. Research 1")}
      {!shared && field("yearLevel", "Year level", "e.g. 4th year")}
      <label className="block text-sm">
        Semester
        <select
          className={academicInput}
          value={value.academicTerm}
          onChange={(e) =>
            onChange({
              ...value,
              academicTerm: e.target.value as AcademicDetails["academicTerm"],
            })
          }
        >
          {["First semester", "Second semester", "Summer"].map((term) => (
            <option key={term}>{term}</option>
          ))}
        </select>
      </label>
      {field("academicYear", "Academic year", "2026-2027")}
      {!shared && field("section", "Section (optional)", "e.g. IT4A")}
      {field("effectiveFrom", "Semester starts (optional)", undefined, "date")}
    </fieldset>
  );
}
