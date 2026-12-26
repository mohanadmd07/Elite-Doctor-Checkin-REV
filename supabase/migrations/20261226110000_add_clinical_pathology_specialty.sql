-- ==============================================================================
-- ELITE HOSPITAL - ADD CLINICAL PATHOLOGY AS CANONICAL SPECIALTY (#22)
-- Run in Supabase SQL Editor or via: supabase db push
-- Safe & idempotent: can be run multiple times without error.
-- ==============================================================================

BEGIN;

-- 1. Drop previous CHECK constraint so updates proceed without 23514 violations
ALTER TABLE public.doctors DROP CONSTRAINT IF EXISTS chk_active_canonical_dept;

-- 2. Normalize and reactivate real Clinical Pathology / Laboratory physicians
--    Excludes placeholder rows ('462' barcode, '181123.10.47.09' Lab Reservation)
--    and preserves any tombstoned records in public.deleted_doctors.
DO $$
BEGIN
  IF to_regclass('public.deleted_doctors') IS NOT NULL THEN
    UPDATE public.doctors d
    SET department = 'Clinical Pathology',
        is_active = true,
        updated_at = now()
    WHERE (
      d.department ILIKE '%clinical pathology%'
      OR d.department ILIKE '%patholog%'
      OR d.department ILIKE '%laboratory%'
      OR d.department ~* '\mlab\M'
      OR d.department ~* '\mcp\M'
      OR d.department ILIKE '%clin path%'
      OR d.department ILIKE '%باثولوج%'
      OR d.department ILIKE '%معمل%'
      OR d.department ILIKE '%مختبر%'
      OR d.department ILIKE '%تحاليل%'
    )
    AND d.id NOT IN ('462', '181123.10.47.09')
    AND NOT EXISTS (
      SELECT 1 FROM public.deleted_doctors dd
      WHERE dd.id = d.id OR lower(dd.id) = lower(d.id)
    );
  ELSE
    UPDATE public.doctors d
    SET department = 'Clinical Pathology',
        is_active = true,
        updated_at = now()
    WHERE (
      d.department ILIKE '%clinical pathology%'
      OR d.department ILIKE '%patholog%'
      OR d.department ILIKE '%laboratory%'
      OR d.department ~* '\mlab\M'
      OR d.department ~* '\mcp\M'
      OR d.department ILIKE '%clin path%'
      OR d.department ILIKE '%باثولوج%'
      OR d.department ILIKE '%معمل%'
      OR d.department ILIKE '%مختبر%'
      OR d.department ILIKE '%تحاليل%'
    )
    AND d.id NOT IN ('462', '181123.10.47.09');
  END IF;
END $$;

-- 3. Explicitly keep non-physician placeholder rows inactive
UPDATE public.doctors
SET department = 'Clinical Pathology',
    is_active = false,
    updated_at = now()
WHERE id IN ('462', '181123.10.47.09');

-- 4. Propagate Clinical Pathology to custom_doctors (if present) and attendance tables
DO $$
BEGIN
  IF to_regclass('public.custom_doctors') IS NOT NULL THEN
    UPDATE public.custom_doctors cd
    SET department = 'Clinical Pathology', updated_at = now()
    WHERE cd.department ILIKE '%laboratory%'
       OR cd.department ILIKE '%patholog%'
       OR cd.department ILIKE '%معمل%'
       OR cd.department ILIKE '%مختبر%'
       OR cd.department ILIKE '%تحاليل%'
       OR cd.department ILIKE '%باثولوج%';
  END IF;
END $$;

UPDATE public.checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%'
   OR department ILIKE '%patholog%'
   OR department ILIKE '%معمل%'
   OR department ILIKE '%مختبر%'
   OR department ILIKE '%تحاليل%'
   OR department ILIKE '%باثولوج%';

UPDATE public.weekly_checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%'
   OR department ILIKE '%patholog%'
   OR department ILIKE '%معمل%'
   OR department ILIKE '%مختبر%'
   OR department ILIKE '%تحاليل%'
   OR department ILIKE '%باثولوج%';

UPDATE public.monthly_checkins
SET department = 'Clinical Pathology'
WHERE department ILIKE '%laboratory%'
   OR department ILIKE '%patholog%'
   OR department ILIKE '%معمل%'
   OR department ILIKE '%مختبر%'
   OR department ILIKE '%تحاليل%'
   OR department ILIKE '%باثولوج%';

-- 5. Recreate CHECK constraint with all 22 canonical medical specialties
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

-- Verification: active physician counts by canonical specialty
SELECT department, COUNT(*) AS active_physicians_count
FROM public.doctors
WHERE is_active = true
GROUP BY department
ORDER BY active_physicians_count DESC;
