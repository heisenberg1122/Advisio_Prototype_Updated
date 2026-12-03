import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/providers/auth-provider";
import { resolveWorkspaceFromPath } from "@research-management/auth";
import { apiClient } from "@/lib/api-client";
import type { AcademicProfile } from "@/components/settings/StudentAcademicDetails";

export interface ProfileData {
  id: string;
  name: string;
  initials: string;
  photoUrl?: string;
  role: string;
  email: string;
  contactNumber: string;
  academicYear?: string;
  program?: string;
  college?: string;
  // Student specific:
  studentId?: string;
  yearLevel?: string;
  section?: string;
  researchInterests?: string;
  // Faculty specific (Adviser, Professor, Panelist):
  employeeId?: string;
  department?: string;
  expertise?: string;
  specialization?: string;
  availability?: string;
  credentials?: string;
  subjects?: string;
  panelDetails?: string;
  // Admin specific:
  position?: string;
}

const DEFAULT_PROFILES: Record<string, ProfileData> = {
  student: {
    id: "student-user",
    name: "Student Researcher",
    initials: "SR",
    role: "student",
    email: "",
    contactNumber: "",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
  },
  adviser: {
    id: "adviser-user",
    name: "Faculty Adviser",
    initials: "FA",
    role: "adviser",
    email: "",
    contactNumber: "",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
  },
  professor: {
    id: "prof-user",
    name: "Course Professor",
    initials: "CP",
    role: "professor",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
    email: "",
    contactNumber: "",
  },
  panelist: {
    id: "panelist-user",
    name: "Defense Panelist",
    initials: "DP",
    role: "panelist",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
    email: "",
    contactNumber: "",
  },
  admin: {
    id: "admin-user",
    name: "System Admin",
    initials: "SA",
    role: "admin",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
    email: "",
    contactNumber: "",
  },
  system_admin: {
    id: "sysadmin-user",
    name: "Super Admin",
    initials: "SA",
    role: "system_admin",
    academicYear: "AY 2025–2026",
    program: "Capstone",
    college: "College of Computing",
    email: "",
    contactNumber: "",
  },
};

export const getInitials = (name: string) => {
  if (!name) return "";
  const parts = name.split(" ");
  const filteredParts = parts.filter(
    (p) => !/^(dr\.?|prof\.?|dean|mr\.?|ms\.?|mrs\.?)$/i.test(p),
  );
  if (filteredParts.length === 0) return name.substring(0, 2).toUpperCase();
  const initials = filteredParts
    .map((p) => p[0])
    .join("")
    .toUpperCase();
  return initials.substring(0, 2);
};

export function useProfile() {
  const pathname = usePathname() || "";
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(true);

  // Determine active role from pathname
  let role = "student";
  if (pathname.includes("/system-admin")) {
    role = "system_admin";
  } else if (pathname.includes("/admin")) {
    role = "admin";
  } else if (pathname.includes("/adviser")) {
    role = "adviser";
  } else if (pathname.includes("/professor")) {
    role = "professor";
  } else if (pathname.includes("/panelist")) {
    role = "panelist";
  }

  useEffect(() => {
    if (typeof window !== "undefined") {
      if (user) {
        const key = `advisio_profile_${role}_${user.id}`;
        let savedOverrides: Partial<ProfileData> = {};
        try {
          savedOverrides = JSON.parse(localStorage.getItem(key) || "{}");
        } catch {
          savedOverrides = {};
        }
        if (role === "student") {
          delete savedOverrides.yearLevel;
          delete savedOverrides.section;
          delete savedOverrides.researchInterests;
          delete savedOverrides.academicYear;
        }
        const dynamicInitials =
          `${user.firstName?.[0] || ""}${user.lastName?.[0] || ""}`.toUpperCase() ||
          "SR";
        const dynamicProfile: ProfileData = {
          id: user.id,
          name:
            `${user.firstName || ""} ${user.lastName || ""}`.trim() || "User",
          initials: dynamicInitials,
          role,
          email: user.email,
          contactNumber: "",
          academicYear: role === "student" ? undefined : "AY 2025–2026",
          college:
            user.college?.name || user.college?.code || "College of Computing",
          program:
            user.program?.name ||
            user.program?.code ||
            "BS Information Technology",
          studentId: user.universityId,
          employeeId: user.universityId,
          position:
            resolveWorkspaceFromPath(pathname)?.label ||
            user.roles?.[0] ||
            "User",
          ...savedOverrides,
        };
        dynamicProfile.initials = getInitials(dynamicProfile.name);
        setProfile(dynamicProfile);
        setLoading(false);
        return;
      }

      const key = `advisio_profile_${role}`;
      const saved = localStorage.getItem(key);
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (
            parsed &&
            !parsed.name?.includes("Juan Reyes") &&
            !parsed.name?.includes("Dr. Rachel Lim")
          ) {
            setProfile(parsed);
          } else {
            const defaultProf = DEFAULT_PROFILES[role];
            localStorage.setItem(key, JSON.stringify(defaultProf));
            setProfile(defaultProf);
          }
        } catch {
          setProfile(DEFAULT_PROFILES[role]);
        }
      } else {
        const defaultProf = DEFAULT_PROFILES[role];
        localStorage.setItem(key, JSON.stringify(defaultProf));
        setProfile(defaultProf);
      }
      setLoading(false);
    }
  }, [role, user]);

  const updateProfile = (data: Partial<ProfileData>) => {
    if (!profile) return false;
    if (role === "student") {
      data = { ...data };
      delete data.yearLevel;
      delete data.section;
      delete data.researchInterests;
      delete data.academicYear;
    }
    const updated = {
      ...profile,
      ...data,
      initials: data.name ? getInitials(data.name) : profile.initials,
    };

    const key = user?.id
      ? `advisio_profile_${role}_${user.id}`
      : `advisio_profile_${role}`;
    try {
      localStorage.setItem(key, JSON.stringify(updated));
    } catch {
      return false;
    }
    setProfile(updated);

    // Dispatch storage event to notify other components (like sidebar/header UserChip)
    window.dispatchEvent(new Event("profile-updated"));
    return true;
  };

  useEffect(() => {
    const refresh = () => {
      if (!user) return;
      const key = `advisio_profile_${role}_${user.id}`;
      try {
        const saved = JSON.parse(localStorage.getItem(key) || "{}");
        if (role === "student") {
          delete saved.yearLevel;
          delete saved.section;
          delete saved.researchInterests;
          delete saved.academicYear;
        }
        setProfile((current) =>
          current
            ? {
                ...current,
                ...saved,
                initials: getInitials(saved.name || current.name),
              }
            : current,
        );
      } catch {}
    };
    window.addEventListener("profile-updated", refresh);
    return () => window.removeEventListener("profile-updated", refresh);
  }, [role, user]);

  useEffect(() => {
    if (role !== "student" || !user?.id) return;
    let disposed = false;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const data = await apiClient.get<AcademicProfile>(
          "/api/workflows/academics/me",
        );
        if (disposed || sequence !== request) return;
        const details = data.current?.academicDetails;
        setProfile((current) =>
          current?.id === user.id
            ? {
                ...current,
                yearLevel: details?.yearLevel ?? data.selfReport.yearLevel,
                section: details?.section ?? data.selfReport.section,
                academicYear: details?.academicYear,
                researchInterests: data.selfReport.interests.join(", "),
              }
            : current,
        );
      } catch {
        /* Settings exposes a retry without substituting unverified local data. */
      }
    };
    void refresh();
    window.addEventListener("academic-profile-updated", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("academic-profile-updated", refresh);
    };
  }, [role, user?.id]);

  return {
    profile: profile || DEFAULT_PROFILES[role],
    loading,
    updateProfile,
  };
}
