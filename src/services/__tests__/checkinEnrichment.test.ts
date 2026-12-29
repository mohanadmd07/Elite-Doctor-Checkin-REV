import { describe, it, expect } from "vitest";
import { resolveEnrichedCheckInDepartment } from "../checkinEnrichment.js";

describe("resolveEnrichedCheckInDepartment", () => {
  it("preserves explicit check-in Nephrology specialty even when static registry has Diabetes", () => {
    // Regression test for Dr. Mohamed Hassan hussein Zaitoun (250523.02.20.28)
    // who was wrongly dispatched to Internal Medicine OPD on 2026-12-29
    const dept = resolveEnrichedCheckInDepartment({
      cleanId: "250523.02.20.28",
      doctorName: "Mohamed Hassan hussein Zaitoun",
      checkinDepartment: "Nephrology",
      registryDepartment: "Diabetes",
    });
    expect(dept).toBe("Nephrology");
  });

  it("preserves explicit check-in Internal Medicine for doctor 1177 instead of forcing Nephrology", () => {
    const dept = resolveEnrichedCheckInDepartment({
      cleanId: "1177",
      doctorName: "Mohamed Said Abd-Elhamid Abd-Elaaty",
      checkinDepartment: "Internal Medicine",
      registryDepartment: "Nephrology",
    });
    expect(dept).toBe("Internal Medicine");
  });

  it("falls back to registry department when check-in department is empty or inactive", () => {
    const dept = resolveEnrichedCheckInDepartment({
      cleanId: "1702",
      doctorName: "Ahmed Hesham Moustafa Ahmed Shamarka",
      checkinDepartment: "",
      registryDepartment: "General surgery Doctor",
    });
    expect(dept).toBe("General Surgery");
  });

  it("applies legacy Radiology override for ID 347 only when check-in department is missing", () => {
    const dept = resolveEnrichedCheckInDepartment({
      cleanId: "347",
      doctorName: "Kareem Mohamed Abdelkader",
      checkinDepartment: "",
      registryDepartment: "Internal Medicine",
    });
    expect(dept).toBe("Radiology");
  });
});
