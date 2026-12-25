export type RolePerson = {
  id: string;
  name: string;
  role: string;
  specialty?: string;
};

export type ReportingRow = {
  id: string;
  department?: string;
  lead?: string;
};

export type SeatRow = {
  name: string;
  department: string;
  lead: string;
  specialty?: string;
};

export type DepartmentLeadMap = Record<
  string,
  { person?: string; revision?: number } | undefined
>;

export function isDepartmentManager(
  person: RolePerson,
  opts?: {
    department?: string;
    departmentLeads?: DepartmentLeadMap;
    reporting?: readonly ReportingRow[];
    seats?: readonly SeatRow[];
  },
): boolean {
  if (person.role === "Manager") return false;
  const reportingRow = opts?.reporting?.find((r) => r.id === person.id);
  const seatRow = opts?.seats?.find((s) => s.name === person.name);
  const dept = (opts?.department || reportingRow?.department || seatRow?.department || "").trim();

  if (dept && opts?.departmentLeads?.[dept]?.person === person.id) return true;
  if (
    opts?.reporting?.some(
      (r) => r.lead === person.id && (!dept || !r.department || r.department === dept),
    )
  ) {
    return true;
  }
  if (
    opts?.seats?.some(
      (s) => s.lead === person.name && (!dept || !s.department || s.department === dept),
    )
  ) {
    return true;
  }
  return false;
}

export function roleDisplayTitle(
  person: RolePerson,
  opts?: {
    department?: string;
    departmentLeads?: DepartmentLeadMap;
    reporting?: readonly ReportingRow[];
    seats?: readonly SeatRow[];
    includeSpecialty?: boolean;
  },
): string {
  if (person.role === "Manager") return "CEO";
  const reportingRow = opts?.reporting?.find((r) => r.id === person.id);
  const seatRow = opts?.seats?.find((s) => s.name === person.name);
  const dept = (opts?.department || reportingRow?.department || seatRow?.department || "").trim();
  const specialty = seatRow?.specialty || person.specialty || person.role;

  if (isDepartmentManager(person, opts)) {
    const title = dept && dept !== "General" ? `${dept} Manager` : "Department Manager";
    if (opts?.includeSpecialty && specialty && specialty.toLowerCase() !== dept.toLowerCase()) {
      return `${title} · ${specialty}`;
    }
    return title;
  }
  return specialty;
}
