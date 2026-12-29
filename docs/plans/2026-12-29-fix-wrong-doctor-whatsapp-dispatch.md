# Fix Wrong Doctor WhatsApp Dispatch Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Eliminate wrong-doctor WhatsApp dispatches by fixing (1) cold-start specialty overwrites in `enrichCheckIn()`, (2) 21 ID-collision contaminated phone numbers across static files and Supabase `doctors`, and (3) `checkin_date` filtering consistency in `getMonthlyCheckinsForDate()`.

**Architecture:** All doctor-call dispatches (WhatsApp webhook, Green-API journal poll, Telegram bot, Admin manual dispatch) resolve on-duty doctors through `getMonthlyCheckinsForDate()` → `enrichCheckIn()` in `server.ts`. Fixing the enrichment priority, warming the Supabase delta sync on cold starts, and purging the 21 cross-doctor phone collisions at both the code and database layers fixes every dispatch channel simultaneously.

**Tech Stack:** TypeScript, Express (`server.ts`), Vitest, Supabase PostgreSQL, WhatsApp Gateway (`gatewayMailbox.ts`) & Green-API.

---

## Verified Root Causes (Forensic Evidence from 2026-12-29)

### 1. Wrong Specialty Dispatched (`Dr. Mohamed Hassan hussein Zaitoun` — Nephrology — paged for Internal Medicine OPD)
- **Live call:** `call_custom_1798549426600_4cfdda` (`2026-12-29T13:03:46Z`, `OPD`, `Internal Medicine`).
- **Live DB state:** In Supabase `doctors`, `custom_doctors`, `checkins`, and `monthly_checkins`, Dr. Zaitoun (`250523.02.20.28`) is **`Nephrology`**.
- **Code defect:**
  1. `getMonthlyCheckinsForDate()` (`server.ts:4120-4224`) never calls `await loadEnrichedDoctorsDatabase()` before calling `enrichCheckIn(c)` (`server.ts:4177`). On cold Vercel serverless instances, only static `COMPILED_DOCTORS` (`src/data/compiledDoctors.ts`) is loaded, missing all 95 `custom_doctors` overrides (including 6 canonical specialty reassignments: `250523.02.20.28`, `1804`, `1141`, `1177`, `3486`, `3573`).
  2. `enrichCheckIn()` (`server.ts:651`) blindly overwrites the check-in's explicit `c.department` (`Nephrology`) with static `doc?.department` (`Diabetes` → `Internal Medicine`).
  3. Hardcoded `NEPHROLOGY_DOCTOR_IDS` (`src/data/specialties.ts:40-48`, `server.ts:654`) also forces `1177` (`Mohamed Said Abd-Elhamid Abd-Elaaty`) back to `Nephrology` even though `custom_doctors` explicitly moved him to `Internal Medicine`.

### 2. Wrong Doctor `@mentioned` on WhatsApp (`@Dr. Reeham Ibrahim Peds Elite *Walid Amber . .*` on General Surgery ER Call)
- **Live call:** `call_custom_1798551039471_529641` (`2026-12-29T13:30:39Z`, `Room ER`, `General Surgery`).
- **Excel & DB state:** In `Elite physicians numbers.xlsx` row 762, numeric code `478` is **`Riham Ebrahim Elsayed Farmawy`** (`طبيب NICU`, phone `01228717661`). In `doctors_compiled.json`, `compiledPhones.ts`, and Supabase `doctors`, ID `478` is **`Walid Amber . .`** (`General Surgery`), who inherited `01228717661` because phone merging matched by stripped ID (`478` vs `Emp.478`) without checking name similarity.
- **Blast radius:** **21 unique doctor IDs** in `src/data/compiledDoctors.ts`, `src/data/doctors_compiled.json`, `src/data/compiledPhones.ts`, and live Supabase `doctors` carry another doctor's phone number:
  `227, 264, 286, 295, 340, 399, 415, 417, 455, 478, 480, 497, 510, 515, 519, 538, 562, 567, 594, 616, 3113`.

### 3. Narrow Query Date Filter Mismatch in `getMonthlyCheckinsForDate()`
- `server.ts:4158` queries `.eq("checkin_date", dateToMatch)` then filters by `getEgyptDateStr(c.timestamp) === dateToMatch` instead of trusting `row.checkin_date || getEgyptDateStr(c.timestamp)`, risking silently dropping pre-registered next-day check-ins created before 19:00 Cairo time.

---

## Implementation Tasks

### Task 1: Extract & Test Safe Check-in Enrichment Logic

**Files:**
- Create: `src/services/checkinEnrichment.ts` (or export testable helper from `server.ts` / shared module)
- Modify: `server.ts:615-665` (`enrichCheckIn`)
- Modify: `src/data/specialties.ts:40-48` (remove `1177` from `NEPHROLOGY_DOCTOR_IDS` since `custom_doctors` explicitly assigns him to `Internal Medicine`, or only apply `NEPHROLOGY_DOCTOR_IDS` when no canonical department is already set)
- Test: `src/services/__tests__/checkinEnrichment.test.ts`

**Step 1: Write failing unit tests**
Cover:
1. A check-in with canonical `department: "Nephrology"` (e.g. Dr. Zaitoun `250523.02.20.28`) MUST retain `"Nephrology"` even if static `COMPILED_DOCTORS` still has `"Diabetes"`.
2. A check-in with canonical `department: "Internal Medicine"` (e.g. `1177`) MUST NOT be forced back to `"Nephrology"` by `NEPHROLOGY_DOCTOR_IDS`.
3. A check-in with missing or non-canonical raw department (e.g. `""` or `"Diabetes"`) falls back to `doc?.department` normalized via `normalizeSpecialty()`.
4. Phone fallback NEVER attaches a `PRECOMPILED_CODE_PHONES` number if the code is not validated / contaminated.

**Step 2: Run test to verify it fails**
Run: `npx vitest run src/services/__tests__/checkinEnrichment.test.ts`
Expected: FAIL because module/helper does not exist yet.

**Step 3: Implement minimal helper & wire into `server.ts:615-665`**
- In `enrichCheckIn(c)`:
  ```ts
  const rawCheckinNorm = c.department ? normalizeSpecialty(c.department) : { active: false, department: "" };
  const docNorm = doc?.department ? normalizeSpecialty(doc.department) : { active: false, department: "" };
  let resolvedDept = rawCheckinNorm.active
    ? rawCheckinNorm.department
    : (docNorm.active ? docNorm.department : (rawCheckinNorm.department || docNorm.department));
  ```
- Only apply legacy hardcoded overrides (`cleanId === "347"`, `NEPHROLOGY_DOCTOR_IDS`) when `c.department` is empty/unmapped (never override an explicit canonical check-in department or `custom_doctors` override).

**Step 4: Run tests to verify pass**
Run: `npx vitest run src/services/__tests__/checkinEnrichment.test.ts`
Expected: PASS.

**Step 5: Commit**
```bash
git add src/services/checkinEnrichment.ts src/services/__tests__/checkinEnrichment.test.ts server.ts src/data/specialties.ts
git commit -m "fix(checkin): preserve explicit check-in specialty instead of overwriting with stale compiled doctors"
```

---

### Task 2: Warm Doctor Registry & Fix `checkin_date` Filter in `getMonthlyCheckinsForDate()`

**Files:**
- Modify: `server.ts:4120-4224` (`getMonthlyCheckinsForDate`)
- Test: `src/services/__tests__/doctorCallDispatcher.test.ts`

**Step 1: Update `getMonthlyCheckinsForDate()`**
1. At the start of `getMonthlyCheckinsForDate()`, call `await loadEnrichedDoctorsDatabase()` (respects the existing 5-minute `DOCTORS_REFRESH_TTL` in-memory cache, so warm lambdas do zero extra DB reads, while cold lambdas load all `custom_doctors` + `custom_doctor_phones` + `deleted_doctors` before enriching check-ins).
2. In the narrow Supabase query (`server.ts:4140-4161`), include `checkin_date` in the mapped check-in object and filter by:
   ```ts
   const sheetDate = row.checkin_date || getEgyptDateStr(row.checkin_timestamp);
   return sheetDate === dateToMatch && c.id.toLowerCase().trim() !== "emp";
   ```
   so pre-registered next-day rows are never dropped by timestamp drift.

**Step 2: Run full test suite**
Run: `npx vitest run`
Expected: All existing and new tests PASS.

**Step 3: Commit**
```bash
git add server.ts
git commit -m "fix(doctor-calls): load enriched doctors before dispatch and respect checkin_date column"
```

---

### Task 3: Purge All 21 ID-Collision Contaminated Phone Numbers (Static Files + Regression Test)

**Files:**
- Modify: `src/data/compiledPhones.ts` (remove the 21 colliding IDs from `PRECOMPILED_CODE_PHONES`)
- Modify: `src/data/compiledDoctors.ts` (clear contaminated `mobileNumber` on those 21 IDs)
- Modify: `src/data/doctors_compiled.json` (clear contaminated `mobileNumber` on those 21 IDs)
- Test: `src/services/__tests__/phoneIntegrity.test.ts`

**Target 21 contaminated IDs (verified against `Elite physicians numbers.xlsx`):**
`227, 264, 286, 295, 340, 399, 415, 417, 455, 478, 480, 497, 510, 515, 519, 538, 562, 567, 594, 616, 3113`.

**Step 1: Write failing integrity test (`src/services/__tests__/phoneIntegrity.test.ts`)**
- Assert none of the 21 known colliding IDs carry the wrong doctor's phone (e.g., `478` `Walid Amber . .` MUST NOT have `01228717661`).
- Assert no duplicate phone number is assigned to two different doctors with mismatched first names in `COMPILED_DOCTORS`.

**Step 2: Run test to verify it fails**
Run: `npx vitest run src/services/__tests__/phoneIntegrity.test.ts`
Expected: FAIL on `478` (`01228717661`) and the other 20 colliding IDs.

**Step 3: Clean static datasets**
- Clear `mobileNumber: ""` for those 21 IDs in `src/data/doctors_compiled.json` and `src/data/compiledDoctors.ts`.
- Remove those 21 keys from `PRECOMPILED_CODE_PHONES` in `src/data/compiledPhones.ts`.

**Step 4: Run test to verify pass**
Run: `npx vitest run src/services/__tests__/phoneIntegrity.test.ts`
Expected: PASS.

**Step 5: Commit**
```bash
git add src/data/compiledPhones.ts src/data/compiledDoctors.ts src/data/doctors_compiled.json src/services/__tests__/phoneIntegrity.test.ts
git commit -m "fix(data): purge 21 ID-collision contaminated phone numbers from compiled doctor datasets"
```

---

### Task 4: Clean Contaminated Phones in Live Supabase Database (Idempotent Migration)

**Files:**
- Create: `supabase/migrations/20261229160000_clear_id_collision_phones.sql`

**Step 1: Write idempotent SQL migration**
Only clear `mobile_number` where BOTH `id` AND the known wrong `mobile_number` match (so if an admin has already corrected a doctor's phone to their real number, it is NOT touched):

```sql
-- Clear 21 ID-collision contaminated phone numbers (only if still holding the wrong doctor's number)
UPDATE public.doctors SET mobile_number = '', updated_at = NOW()
WHERE (id, mobile_number) IN (
  ('478', '01228717661'),   -- Walid Amber . . had Riham Ebrahim (NICU) phone
  ('562', '01550189963'),   -- Abdelrhman Mahmoud had Ranya Swed phone
  ('567', '01156565900'),   -- Eslam Hamdy had Sherif Marawan phone
  ('510', '01274709989'),   -- Amr Raghab had Moustafa El Sayed phone
  ('480', '01062103243'),   -- Majed saad Malika had Mamdoh Shams phone
  ('538', '01098619959'),   -- Moustafa Abd Elnaby had Ahmed Elgizawy phone
  ('286', '01001469273'),   -- Ayman Ibrahim had Hany Adel phone
  ('340', '01112568416'),   -- Ahmed Hasanen had Mohamed Salah phone
  ('515', '01004670691'),   -- ragab Elbeltagy had Mahmoud Hashiesh phone
  ('295', '01127791717'),   -- Ahmed Mohamed Abass had Mohamed Mohy phone
  ('227', '01157424848'),   -- Magdy aleryan had Ossama Refaay phone
  ('417', '01222899191'),   -- Ahmed Elsaied Awad had Gamal ElGHeriany phone
  ('616', '01005084562'),   -- Haytham Elmohamdy had Sara Salama phone
  ('594', '01001633564'),   -- Ahmed Saad elden had Wael Khedr phone
  ('455', '01005080623'),   -- Ahmed Helmy had Ghada Elsayaad phone
  ('3113', '01221596270'),  -- Maya Mohamed had Hussain Abdulaziz phone
  ('415', '01222148642'),   -- Bassem Aboghonima had Abdelsalam Alaskary phone
  ('519', '01092936216'),   -- Mostafa Abdelaziz had Mahmoud Nawar phone
  ('497', '01000918711'),   -- Azza Al-Shenety had Hossam abdelhaleem phone
  ('264', '01285802930'),   -- Sahar Karadawy had Abdullah Maher phone
  ('399', '01026884808')    -- Ahmed Gouda had Moustafa ELHarony phone
);

-- Also clear contaminated mobile_number on existing checkins/monthly_checkins for those exact (doctor_id, mobile_number) pairs
UPDATE public.checkins SET mobile_number = ''
WHERE (doctor_id, mobile_number) IN (
  ('478', '01228717661'), ('562', '01550189963'), ('567', '01156565900'),
  ('510', '01274709989'), ('480', '01062103243'), ('538', '01098619959'),
  ('286', '01001469273'), ('340', '01112568416'), ('515', '01004670691'),
  ('295', '01127791717'), ('227', '01157424848'), ('417', '01222899191'),
  ('616', '01005084562'), ('594', '01001633564'), ('455', '01005080623'),
  ('3113', '01221596270'), ('415', '01222148642'), ('519', '01092936216'),
  ('497', '01000918711'), ('264', '01285802930'), ('399', '01026884808')
);

UPDATE public.monthly_checkins SET mobile_number = ''
WHERE (doctor_id, mobile_number) IN (
  ('478', '01228717661'), ('562', '01550189963'), ('567', '01156565900'),
  ('510', '01274709989'), ('480', '01062103243'), ('538', '01098619959'),
  ('286', '01001469273'), ('340', '01112568416'), ('515', '01004670691'),
  ('295', '01127791717'), ('227', '01157424848'), ('417', '01222899191'),
  ('616', '01005084562'), ('594', '01001633564'), ('455', '01005080623'),
  ('3113', '01221596270'), ('415', '01222148642'), ('519', '01092936216'),
  ('497', '01000918711'), ('264', '01285802930'), ('399', '01026884808')
);
```

**Step 2: Apply migration to Supabase and verify**
Verify `SELECT id, name, mobile_number FROM doctors WHERE id = '478'` returns `mobile_number = ''`.

**Step 3: Commit**
```bash
git add supabase/migrations/20261229160000_clear_id_collision_phones.sql
git commit -m "fix(db): add migration to clear 21 ID-collision contaminated physician phones"
```

---

### Task 5: End-to-End Verification

1. Run full test suite: `npx vitest run`
2. Run TypeScript typecheck / build: `npm run build`
3. Verify against live 2026-12-29 roster using a dry-run preview (no WhatsApp message sent):
   - Preview `Internal Medicine` OPD call → returns ONLY `[Yousra, Heba, Shrouk]` (Dr. Zaitoun is in `Nephrology`, NOT `Internal Medicine`).
   - Preview `General Surgery` ER call → no physician carries `01228717661` (Dr. Riham Ebrahim's NICU phone).
