import { describe, it, expect } from "vitest";
import { COMPILED_DOCTORS } from "../../data/compiledDoctors.js";
import { PRECOMPILED_CODE_PHONES } from "../../data/compiledPhones.js";

/**
 * Known ID-collision pairs where a numeric Excel code collided with an Emp.<id> physician code
 * and attached a completely different doctor's phone number (e.g. ID 478 Walid Amber got
 * Riham Ebrahim's NICU phone 01228717661).
 */
const CONTAMINATED_ID_PHONES: Record<string, string> = {
  "478": "01228717661",
  "562": "01550189963",
  "567": "01156565900",
  "510": "01274709989",
  "480": "01062103243",
  "538": "01098619959",
  "286": "01001469273",
  "340": "01112568416",
  "515": "01004670691",
  "295": "01127791717",
  "227": "01157424848",
  "417": "01222899191",
  "616": "01005084562",
  "594": "01001633564",
  "455": "01005080623",
  "3113": "01221596270",
  "415": "01222148642",
  "519": "01092936216",
  "497": "01000918711",
  "264": "01285802930",
  "399": "01026884808",
};

describe("Physician phone data integrity (ID-collision guard)", () => {
  it("COMPILED_DOCTORS has no known ID-collision contaminated phone numbers", () => {
    const failures: string[] = [];
    for (const doc of COMPILED_DOCTORS) {
      const cleanId = String(doc.id || "").trim().replace(/^(emp\.|emp)/i, "");
      const badPhone = CONTAMINATED_ID_PHONES[cleanId];
      if (badPhone && doc.mobileNumber === badPhone) {
        failures.push(`ID ${cleanId} (${doc.name}) still has contaminated phone ${badPhone}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("PRECOMPILED_CODE_PHONES has no known ID-collision contaminated phone numbers", () => {
    const failures: string[] = [];
    for (const [id, badPhone] of Object.entries(CONTAMINATED_ID_PHONES)) {
      if (PRECOMPILED_CODE_PHONES[id] === badPhone) {
        failures.push(`PRECOMPILED_CODE_PHONES[${id}] still has contaminated phone ${badPhone}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
