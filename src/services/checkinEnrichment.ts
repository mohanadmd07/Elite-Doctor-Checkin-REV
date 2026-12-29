import { normalizeSpecialty, NEPHROLOGY_DOCTOR_IDS } from "../data/specialties.js";

/**
 * Resolves the canonical department for a check-in record without allowing stale
 * static compiled-doctor defaults to overwrite an explicit live check-in specialty.
 *
 * Priority:
 * 1. Explicit active canonical department already stored on the check-in record
 *    (e.g., Dr. Zaitoun checked in under Nephrology must never be overwritten by
 *    static compiledDoctors "Diabetes" -> "Internal Medicine").
 * 2. Legacy hardcoded overrides (ID 347 -> Radiology, NEPHROLOGY_DOCTOR_IDS -> Nephrology)
 *    only when the check-in itself lacks an active canonical specialty.
 * 3. Authoritative doctor registry department (normalized).
 */
export function resolveEnrichedCheckInDepartment(params: {
  cleanId: string;
  doctorName?: string;
  checkinDepartment?: string;
  registryDepartment?: string;
}): string {
  const { cleanId, doctorName, checkinDepartment, registryDepartment } = params;
  const checkinNorm = checkinDepartment ? normalizeSpecialty(checkinDepartment) : { active: false, department: "" };
  if (checkinNorm.active) {
    return checkinNorm.department;
  }

  if (cleanId === "347" || (doctorName && doctorName.toLowerCase().includes("kareem mohamed abdelkader"))) {
    return "Radiology";
  }
  if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
    return "Nephrology";
  }

  const registryNorm = registryDepartment ? normalizeSpecialty(registryDepartment) : { active: false, department: "" };
  if (registryNorm.active) {
    return registryNorm.department;
  }

  return checkinNorm.department || registryNorm.department || "General";
}
