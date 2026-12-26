-- ==============================================================================
-- ELITE HOSPITAL - MEDICAL SPECIALTIES STANDARDIZATION & DATABASE OPTIMIZATION
-- Run this complete script in the Supabase SQL Editor (SQL Editor -> New query -> Run)
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. ENSURE ATTENDANCE TABLES AND COLUMNS EXIST (Resolves Error 42P01 & 42703)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.doctors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    arabic_name TEXT,
    department TEXT NOT NULL DEFAULT 'General',
    mobile_number TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS department TEXT DEFAULT 'General';

-- Drop previous CHECK constraint upfront so batch updates proceed without 23514 conflicts
ALTER TABLE public.doctors DROP CONSTRAINT IF EXISTS chk_active_canonical_dept;

CREATE TABLE IF NOT EXISTS public.checkins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doctor_id TEXT NOT NULL,
    doctor_name TEXT NOT NULL,
    doctor_arabic_name TEXT,
    department TEXT NOT NULL,
    shifts TEXT[] NOT NULL DEFAULT '{}',
    mobile_number TEXT,
    checkin_timestamp TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    checkin_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.weekly_checkins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doctor_id TEXT NOT NULL,
    doctor_name TEXT NOT NULL,
    doctor_arabic_name TEXT,
    department TEXT NOT NULL,
    shifts TEXT[] NOT NULL DEFAULT '{}',
    mobile_number TEXT,
    checkin_timestamp TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    checkin_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.monthly_checkins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doctor_id TEXT NOT NULL,
    doctor_name TEXT NOT NULL,
    doctor_arabic_name TEXT,
    department TEXT NOT NULL,
    shifts TEXT[] NOT NULL DEFAULT '{}',
    mobile_number TEXT,
    checkin_timestamp TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    checkin_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Ensure checkin_date column exists and backfill values from timestamp
ALTER TABLE public.checkins ADD COLUMN IF NOT EXISTS checkin_date DATE DEFAULT CURRENT_DATE;
UPDATE public.checkins 
SET checkin_date = (checkin_timestamp AT TIME ZONE 'Africa/Cairo')::DATE 
WHERE checkin_date IS NULL;

ALTER TABLE public.weekly_checkins ADD COLUMN IF NOT EXISTS checkin_date DATE DEFAULT CURRENT_DATE;
UPDATE public.weekly_checkins 
SET checkin_date = (checkin_timestamp AT TIME ZONE 'Africa/Cairo')::DATE 
WHERE checkin_date IS NULL;

ALTER TABLE public.monthly_checkins ADD COLUMN IF NOT EXISTS checkin_date DATE DEFAULT CURRENT_DATE;
UPDATE public.monthly_checkins 
SET checkin_date = (checkin_timestamp AT TIME ZONE 'Africa/Cairo')::DATE 
WHERE checkin_date IS NULL;

-- ==============================================================================
-- 2. DEDUPLICATE ATTENDANCE RECORDS (Resolves Error 23505)
-- ==============================================================================

-- Deduplicate weekly_checkins keeping the latest entry per doctor per date
DELETE FROM public.weekly_checkins
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY doctor_id, checkin_date 
      ORDER BY checkin_timestamp DESC, created_at DESC, id DESC
    ) AS rn
    FROM public.weekly_checkins
  ) dupes WHERE dupes.rn > 1
);

-- Deduplicate monthly_checkins keeping the latest entry per doctor per date
DELETE FROM public.monthly_checkins
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY doctor_id, checkin_date 
      ORDER BY checkin_timestamp DESC, created_at DESC, id DESC
    ) AS rn
    FROM public.monthly_checkins
  ) dupes WHERE dupes.rn > 1
);

-- Deduplicate daily checkins keeping the latest entry per doctor
DELETE FROM public.checkins
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY doctor_id 
      ORDER BY checkin_timestamp DESC, created_at DESC, id DESC
    ) AS rn
    FROM public.checkins
  ) dupes WHERE dupes.rn > 1
);

-- ==============================================================================
-- 3. CLEAN STRINGS & NORMALIZE CANONICAL SPECIALTIES IN public.doctors
-- ==============================================================================

UPDATE public.doctors
SET department = TRIM(REPLACE(department, E'\u00A0', ' '))
WHERE department IS NOT NULL;

-- Emergency Medicine (Separate Specialty)
UPDATE public.doctors
SET department = 'Emergency Medicine', is_active = true, updated_at = now()
WHERE department ILIKE '%emerg%';

-- Nephrology (Separate Specialty - All 31 physicians active)
UPDATE public.doctors
SET department = 'Nephrology', is_active = true, updated_at = now()
WHERE department ILIKE '%nephrology%'
   OR department ILIKE '%nephro%'
   OR department ILIKE '%kidney%'
   OR department ILIKE '%renal%'
   OR department ILIKE '%dialysis%'
   OR department ILIKE '%غسيل كلوي%'
   OR department ILIKE '%كلي%'
   OR department ILIKE '%كلى%'
   OR department = 'طبيب باطن وكلي'
   OR department = 'طبيب باطن وكلى'
   OR id IN (
     '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
     '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
     '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
     '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
     '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
     '260522.05.46.18', '300925.10.01.27'
   );

-- Nutrition (Separate Specialty - All 17 physicians active)
UPDATE public.doctors
SET department = 'Nutrition', is_active = true, updated_at = now()
WHERE department ILIKE '%nutrition%'
   OR id IN (
     '30', '83', '84', '456', '518', '1498', '2036', '2071', '2107',
     '2800', '2830', '3154', '3393', '091024.02.43.56', '101122.04.33.37',
     '181022.08.29.10', '190223.11.46.50'
   );

-- General Surgery (including Vascular Surgery & iVein)
UPDATE public.doctors
SET department = 'General Surgery', updated_at = now()
WHERE department ILIKE '%general surgery%'
   OR department ILIKE '%الجراحة العامة%'
   OR department IN ('GS Doctor', 'General')
   OR department ILIKE '%vascular%'
   OR department = 'iVein'
   OR department ILIKE '%git surgery%'
   OR department ILIKE '%git and pancreas%'
   OR department ILIKE '%bariatric%'
   OR department ILIKE '%pediatric surgery%'
   OR department ILIKE '%pediatric oncology surgery%'
   OR department ILIKE '%endocrine surgery%'
   OR department ILIKE '%colorectal%'
   OR department ILIKE '%breast surgery%'
   OR department ILIKE '%plastic surgery%'
   OR department ILIKE '%hand and microsurgery%'
   OR department ILIKE '%maxillofacial%';

-- Internal Medicine (excluding Nephrology & Nutrition which are now independent)
UPDATE public.doctors
SET department = 'Internal Medicine', updated_at = now()
WHERE (department ILIKE '%internal medicine%'
   OR department ILIKE '%باطن%'
   OR department ILIKE '%pulmonology%'
   OR department ILIKE '%pulmonary%'
   OR department ILIKE '%hematology%'
   OR department ILIKE '%haematologist%'
   OR department ILIKE '%endocrinolog%'
   OR department ILIKE '%diabetes%'
   OR department ILIKE '%thyroid%'
   OR department ILIKE '%pituitary%'
   OR department ILIKE '%الغدة النخامية%'
   OR department ILIKE '%rheumatolog%'
   OR department ILIKE '%hepatolog%'
   OR department ILIKE '%hepatica%'
   OR department ILIKE '%liver transplantation%'
   OR department ILIKE '%gastroenterology%'
   OR department ILIKE '%infectious disease%'
   OR department ILIKE '%immunology%')
   AND department NOT ILIKE '%nephrology%'
   AND department NOT ILIKE '%كلي%'
   AND department != 'طبيب باطن وكلي'
   AND department NOT ILIKE '%nutrition%';

-- ICU (excluding Emergency Medicine which is now independent)
UPDATE public.doctors
SET department = 'ICU', updated_at = now()
WHERE (department = 'ICU'
   OR department ILIKE 'ICU%'
   OR department ILIKE '%critical care%'
   OR department ILIKE '%حالات حرجة%'
   OR department ILIKE '%sicu%')
   AND department NOT ILIKE '%emerg%';

-- Cardiology
UPDATE public.doctors
SET department = 'Cardiology', updated_at = now()
WHERE (department ILIKE '%cardiology%'
   OR department ILIKE '%القلب%'
   OR department ILIKE '%قلب%'
   OR department ILIKE '%structural heart%'
   OR department ILIKE '%heart failure%'
   OR department ILIKE '%cardiac rehabilitation%'
   OR department ILIKE '%holter%'
   OR department ILIKE '%echo%')
   AND department NOT ILIKE '%pediatric%';

-- Pediatrics (excluding Pediatric Nutrition & Pediatric Cardiology)
UPDATE public.doctors
SET department = 'Pediatrics', updated_at = now()
WHERE (department ILIKE '%pediatric%' OR department ILIKE '%اطفال%')
  AND department NOT ILIKE '%nutrition%'
  AND department NOT ILIKE '%cardiology%';

-- Cardiothoracic Surgery
UPDATE public.doctors
SET department = 'Cardiothoracic Surgery', updated_at = now()
WHERE department ILIKE '%cardiothoracic%';

-- Urology
UPDATE public.doctors
SET department = 'Urology', updated_at = now()
WHERE department ILIKE '%urology%'
   OR department ILIKE '%مسالك%';

-- Orthopedic Surgery
UPDATE public.doctors
SET department = 'Orthopedic Surgery', updated_at = now()
WHERE department ILIKE '%orthopedic%'
   OR department ILIKE '%orthopedics%'
   OR department ILIKE '%عظام%';

-- Neurosurgery
UPDATE public.doctors
SET department = 'Neurosurgery', updated_at = now()
WHERE department ILIKE '%neurosurgery%'
   OR department ILIKE '%spine surgeon%';

-- Oncology
UPDATE public.doctors
SET department = 'Oncology', updated_at = now()
WHERE department ILIKE '%oncology%'
   OR department ILIKE '%اورام%';

-- ENT
UPDATE public.doctors
SET department = 'ENT', updated_at = now()
WHERE department = 'ENT'
   OR department ILIKE '%ent%'
   OR department ILIKE '%ear%'
   OR department ILIKE '%audiometry%'
   OR department ILIKE '%swallowing%';

-- Obstetrics and gynecology
UPDATE public.doctors
SET department = 'Obstetrics and gynecology', updated_at = now()
WHERE department ILIKE '%obstetrics%'
   OR department ILIKE '%gynecology%'
   OR department ILIKE '%نساء%'
   OR department = '4D'
   OR department ILIKE '%breast feeding%';

-- Radiology (including Interventional Radiology & Radiology Coordinator)
UPDATE public.doctors
SET department = 'Radiology', is_active = true, updated_at = now()
WHERE department ILIKE '%radiology%'
   OR department ILIKE '%rad coordinator%'
   OR department ILIKE '%radiology coordinator%'
   OR id = '347'
   OR department ILIKE '%intervential%'
   OR department ILIKE '%interventional%'
   OR department ILIKE '%x ray%'
   OR department ILIKE '%ct%'
   OR department ILIKE '%mri%'
   OR department = 'U/S'
   OR department ILIKE '%ultrasound%'
   OR department ILIKE '%rad doctor%';

-- Physiotherapy
UPDATE public.doctors
SET department = 'Physiotherapy', updated_at = now()
WHERE department ILIKE '%physiotherapy%'
   OR department ILIKE '%physiotherpy%'
   OR department ILIKE '%physical medicine%'
   OR department ILIKE '%علاج طبيعي%'
   OR department ILIKE '%low back pain%'
   OR department ILIKE '%prp injection%';

-- Anesthesiology & Pain Therapy
UPDATE public.doctors
SET department = 'Anesthesiology & Pain Therapy', updated_at = now()
WHERE department ILIKE '%anesthesia%'
   OR department ILIKE '%pain therapy%'
   OR department ILIKE '%تخدير%';

-- Clinical Pharmacy (Independent Specialty)
UPDATE public.doctors
SET department = 'Clinical Pharmacy', is_active = true, updated_at = now()
WHERE department ILIKE '%clinical pharmacy%'
   OR department ILIKE '%pharmac%'
   OR department = 'Pharmacist'
   OR department = 'Clinical Pharmacy';

-- OPD Coordinator (Independent Specialty - strictly for OPD coordinators)
UPDATE public.doctors
SET department = 'OPD Coordinator', is_active = true, updated_at = now()
WHERE (department ILIKE '%opd coordinator%' OR department = 'OPD Coordinator')
  AND id != '347'
  AND department NOT ILIKE '%rad%';

-- Home Care (Independent Specialty - Home Visits & Care)
UPDATE public.doctors
SET department = 'Home Care', is_active = true, updated_at = now()
WHERE department ILIKE '%home visit%'
   OR department ILIKE '%home care%'
   OR department ILIKE '%زيارات منزلية%'
   OR department ILIKE '%رعاية منزلية%'
   OR department IN ('Home Visit', 'Home Visits', 'Home Care');

-- Clinical Pathology (Independent Specialty - Clinical Pathology & Laboratory Medicine)
-- Excludes placeholder rows ('462' barcode, '181123.10.47.09' Lab Reservation)
UPDATE public.doctors
SET department = 'Clinical Pathology', is_active = true, updated_at = now()
WHERE (
  department ILIKE '%clinical pathology%'
  OR department ILIKE '%patholog%'
  OR department ILIKE '%laboratory%'
  OR department ~* '\mlab\M'
  OR department ~* '\mcp\M'
  OR department ILIKE '%clin path%'
  OR department ILIKE '%باثولوج%'
  OR department ILIKE '%معمل%'
  OR department ILIKE '%مختبر%'
  OR department ILIKE '%تحاليل%'
)
AND id NOT IN ('462', '181123.10.47.09');

-- Explicitly keep non-physician lab placeholder rows inactive
UPDATE public.doctors
SET department = 'Clinical Pathology', is_active = false, updated_at = now()
WHERE id IN ('462', '181123.10.47.09');

-- Ensure all physicians in the 22 canonical specialties are marked active
UPDATE public.doctors
SET is_active = true, updated_at = now()
WHERE department IN (
  'Internal Medicine',
  'General Surgery',
  'ICU',
  'Emergency Medicine',
  'Cardiology',
  'Pediatrics',
  'Nephrology',
  'Nutrition',
  'Cardiothoracic Surgery',
  'Urology',
  'Orthopedic Surgery',
  'Neurosurgery',
  'Oncology',
  'ENT',
  'Obstetrics and gynecology',
  'Radiology',
  'Physiotherapy',
  'Anesthesiology & Pain Therapy',
  'Clinical Pharmacy',
  'OPD Coordinator',
  'Home Care',
  'Clinical Pathology'
)
AND id NOT IN ('462', '181123.10.47.09');

-- ==============================================================================
-- 4. SOFT-DEACTIVATE EXCLUDED & NON-INPATIENT PHYSICIANS
-- ==============================================================================

UPDATE public.doctors
SET is_active = false, updated_at = now()
WHERE department ILIKE '%dental%'
   OR department ILIKE '%orthodontist%'
   OR department ILIKE '%dermatolog%'
   OR department ILIKE '%cosmotolog%'
   OR department ILIKE '%جلدية%'
   OR department ILIKE '%hair transplant%'
   OR department ILIKE '%psoriasis%'
   OR department ILIKE '%ophthalmolog%'
   OR department ILIKE '%neurolog%'
   OR department ILIKE '%neuropsychiatr%'
   OR department ILIKE '%pediatric cardiology%'
   OR department ILIKE '%nurse%'
   OR department ILIKE '%medical records%'
   OR department ILIKE '%speciality%'
   OR department ILIKE '%check up%'
   OR department ILIKE '%offers%'
   OR department ILIKE '%visiting doctor%'
   OR department ILIKE '%online consultation%'
   OR department ILIKE '%eeg%'
   OR department ILIKE '%nerve conduction%'
   OR department ILIKE '%forensic%'
   OR department ILIKE '%toxoclogy%'
   OR department ILIKE '%external services%'
   OR department IN ('OR', 'NULL', 'Other');

-- Fix any NULL is_active rows
UPDATE public.doctors
SET is_active = false, updated_at = now()
WHERE is_active IS NULL;

-- Any row not in canonical 22 is marked inactive
UPDATE public.doctors
SET is_active = false, updated_at = now()
WHERE department IS NULL
   OR department NOT IN (
    'Internal Medicine',
    'General Surgery',
    'ICU',
    'Emergency Medicine',
    'Cardiology',
    'Pediatrics',
    'Nephrology',
    'Nutrition',
    'Cardiothoracic Surgery',
    'Urology',
    'Orthopedic Surgery',
    'Neurosurgery',
    'Oncology',
    'ENT',
    'Obstetrics and gynecology',
    'Radiology',
    'Physiotherapy',
    'Anesthesiology & Pain Therapy',
    'Clinical Pharmacy',
    'OPD Coordinator',
    'Home Care',
    'Clinical Pathology'
  );

-- Sync custom_doctors table if it exists
DO $$
BEGIN
  IF to_regclass('public.custom_doctors') IS NOT NULL THEN
    UPDATE public.custom_doctors cd
    SET department = d.department, updated_at = now()
    FROM public.doctors d
    WHERE cd.id = d.id;
  END IF;
END $$;

-- ==============================================================================
-- 5. PROPAGATE STANDARDIZED DEPARTMENTS TO ATTENDANCE TABLES
-- ==============================================================================

UPDATE public.checkins c
SET department = d.department
FROM public.doctors d
WHERE c.doctor_id = d.id OR replace(lower(c.doctor_id), 'emp.', '') = replace(lower(d.id), 'emp.', '');

UPDATE public.weekly_checkins wc
SET department = d.department
FROM public.doctors d
WHERE wc.doctor_id = d.id OR replace(lower(wc.doctor_id), 'emp.', '') = replace(lower(d.id), 'emp.', '');

UPDATE public.monthly_checkins mc
SET department = d.department
FROM public.doctors d
WHERE mc.doctor_id = d.id OR replace(lower(mc.doctor_id), 'emp.', '') = replace(lower(d.id), 'emp.', '');

-- Explicitly guarantee Kareem Mohamed Abdelkader Mohamed (ID 347) is in Radiology across all tables
UPDATE public.checkins
SET department = 'Radiology'
WHERE doctor_id IN ('347', 'emp.347', 'emp347')
   OR doctor_name ILIKE '%kareem Mohamed Abdelkader Mohamed%';

UPDATE public.weekly_checkins
SET department = 'Radiology'
WHERE doctor_id IN ('347', 'emp.347', 'emp347')
   OR doctor_name ILIKE '%kareem Mohamed Abdelkader Mohamed%';

UPDATE public.monthly_checkins
SET department = 'Radiology'
WHERE doctor_id IN ('347', 'emp.347', 'emp347')
   OR doctor_name ILIKE '%kareem Mohamed Abdelkader Mohamed%';

-- Explicitly guarantee all 31 Nephrology physicians are in Nephrology across all attendance tables
UPDATE public.checkins
SET department = 'Nephrology'
WHERE doctor_id IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
) OR replace(lower(doctor_id), 'emp.', '') IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
);

UPDATE public.weekly_checkins
SET department = 'Nephrology'
WHERE doctor_id IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
) OR replace(lower(doctor_id), 'emp.', '') IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
);

UPDATE public.monthly_checkins
SET department = 'Nephrology'
WHERE doctor_id IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
) OR replace(lower(doctor_id), 'emp.', '') IN (
  '55', '56', '57', '58', '251', '252', '348', '401', '724', '1177',
  '2300', '2542', '2631', '2649', '3255', '3536', '030723.09.23.26',
  '030822.11.20.21', '030822.11.21.36', '041123.12.39.10', '041124.05.24.17',
  '051123.02.59.41', '070225.11.20.37', '100824.10.08.23', '110225.01.59.17',
  '160726.01.40.36', '180126.03.03.04', '180726.02.44.44', '200123.04.03.57',
  '260522.05.46.18', '300925.10.01.27'
);

-- Explicitly guarantee Home Care physicians are in Home Care across all attendance tables
UPDATE public.checkins
SET department = 'Home Care'
WHERE department ILIKE '%home visit%' OR department ILIKE '%home care%' OR department IN ('Home Visit', 'Home Visits');

UPDATE public.weekly_checkins
SET department = 'Home Care'
WHERE department ILIKE '%home visit%' OR department ILIKE '%home care%' OR department IN ('Home Visit', 'Home Visits');

UPDATE public.monthly_checkins
SET department = 'Home Care'
WHERE department ILIKE '%home visit%' OR department ILIKE '%home care%' OR department IN ('Home Visit', 'Home Visits');

-- Explicitly guarantee Clinical Pathology physicians are in Clinical Pathology across all attendance tables
UPDATE public.checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%' OR department ILIKE '%patholog%' OR department ILIKE '%معمل%' OR department ILIKE '%مختبر%' OR department ILIKE '%تحاليل%' OR department ILIKE '%باثولوج%';

UPDATE public.weekly_checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%' OR department ILIKE '%patholog%' OR department ILIKE '%معمل%' OR department ILIKE '%مختبر%' OR department ILIKE '%تحاليل%' OR department ILIKE '%باثولوج%';

UPDATE public.monthly_checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%' OR department ILIKE '%patholog%' OR department ILIKE '%معمل%' OR department ILIKE '%مختبر%' OR department ILIKE '%تحاليل%' OR department ILIKE '%باثولوج%';

-- ==============================================================================
-- 6. CREATE INDEXES & CONSTRAINTS SAFELY
-- ==============================================================================

-- Rebuild doctor indexes
DROP INDEX IF EXISTS public.idx_doctors_dept;
DROP INDEX IF EXISTS public.idx_doctors_active_dept;

CREATE INDEX IF NOT EXISTS idx_doctors_active_dept_fast 
ON public.doctors (department) 
WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_doctors_active_dept_name 
ON public.doctors (department, name) 
WHERE is_active = true;

-- Unique Indexes on Attendance Tables
CREATE UNIQUE INDEX IF NOT EXISTS idx_weekly_checkins_doctor_date 
ON public.weekly_checkins (doctor_id, checkin_date);

CREATE UNIQUE INDEX IF NOT EXISTS idx_monthly_checkins_doctor_date 
ON public.monthly_checkins (doctor_id, checkin_date);

CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_doctor_id_unique 
ON public.checkins (doctor_id);

-- Enforce canonical medical nomenclature with CHECK constraint
ALTER TABLE public.doctors DROP CONSTRAINT IF EXISTS chk_active_canonical_dept;
ALTER TABLE public.doctors ADD CONSTRAINT chk_active_canonical_dept
CHECK (
  is_active = false OR department IN (
    'Internal Medicine',
    'General Surgery',
    'ICU',
    'Emergency Medicine',
    'Cardiology',
    'Pediatrics',
    'Nephrology',
    'Nutrition',
    'Cardiothoracic Surgery',
    'Urology',
    'Orthopedic Surgery',
    'Neurosurgery',
    'Oncology',
    'ENT',
    'Obstetrics and gynecology',
    'Radiology',
    'Physiotherapy',
    'Anesthesiology & Pain Therapy',
    'Clinical Pharmacy',
    'OPD Coordinator',
    'Home Care',
    'Clinical Pathology'
  )
);

COMMIT;

-- Final Verification: Active physician count by canonical department
SELECT department, COUNT(*) AS active_physicians_count
FROM public.doctors
WHERE is_active = true
GROUP BY department
ORDER BY active_physicians_count DESC;
