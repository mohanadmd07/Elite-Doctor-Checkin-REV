import dotenv from "dotenv";
dotenv.config();

import express from "express";
import compression from "compression";
import path from "path";
import fs from "fs";
import { COMPILED_DOCTORS } from "./src/data/compiledDoctors.js";
import { PRECOMPILED_CODE_PHONES, PRECOMPILED_NAME_PHONES } from "./src/data/compiledPhones.js";
import { getSupabase, getSupabaseConfig, fetchAllRowsFromSupabase, resetSupabaseClient } from "./src/db/supabase.js";
import {
  verifyDailySheetCronAuth,
  resolveCronTrigger,
  evaluateCairoTimeGuard,
  hasCronAlreadySentToday,
  recordDailySheetDispatchLog,
  getLastCronRun,
  type DispatchFormat
} from "./src/services/dailySheetCronGuard.js";

// Lazy-loaded heavy modules (only loaded by Excel/SVG endpoints so hot webhooks & APIs cold-start fast)
let cachedExcelJS: any = null;
async function getExcelJS(): Promise<any> {
  if (!cachedExcelJS) {
    const mod = await import("exceljs");
    cachedExcelJS = (mod as any).default || mod;
  }
  return cachedExcelJS;
}
import {
  processDoctorCallWebhook,
  getDoctorCallRecords,
  reDispatchDoctorCall,
  checkWhatsAppAutomationStatus,
  sendTestDoctorCallAlert,
  isAutomationPaused,
  setAutomationPaused,
  setGreenApiWebhookUrl,
  pollGreenApiNotifications,
  runOpportunisticJournalPoll,
  getRecentWebhookAuditLogs,
  previewCustomDoctorCall,
  sendCustomDoctorCall,
  getHospitalDutyDate,
  resolveHospitalDutyDate,
  runCorruptedCallDatesRepair
} from "./src/services/doctorCallDispatcher.js";
import { prayerRouter } from "./src/routes/prayerRoutes.js";
import { runGatewayBackup } from "./src/services/gatewayBackup.js";
import { createTelegramRouter } from "./src/routes/telegramRoutes.js";

// In-memory cache for latest client-rendered Retina header image
let LATEST_RENDERED_HEADER_BASE64: string | null = null;

// Ensure local fallback data directory path is defined before boot calls
const DATA_DIR = process.env.VERCEL
  ? path.join("/tmp", "data")
  : path.join(process.cwd(), "data");
const CHECKINS_FILE = path.join(DATA_DIR, "checkins.json");
const CUSTOM_DOCTORS_FILE = path.join(DATA_DIR, "custom_doctors.json");
const DELETED_DOCTORS_FILE = path.join(DATA_DIR, "deleted_doctors.json");

// Global Mobile Numbers lookup Maps populated from the Excel sheet
const mobileNumbersByCodeMap = new Map<string, string>();
const mobileNumbersByNameMap = new Map<string, string>();

// Fast indexed maps for O(1) doctor lookups and instant searching
let DOCTORS_BY_ID_MAP = new Map<string, any>();
let DOCTORS_BY_NAME_MAP = new Map<string, any>();
let PREINDEXED_SEARCH_DATABASE: {
  doc: any;
  normId: string;
  normName: string;
  normAra: string;
  normDept: string;
  normMob: string;
}[] = [];

function normalizeId(id: string): string {
  return (id || "").trim().toLowerCase().replace(/^emp\./, "").replace(/^emp/, "");
}

function normalizeName(name: string): string {
  return (name || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeArabic(text: string): string {
  if (!text) return "";
  return text
    .trim()
    .toLowerCase()
    // Strip diacritics / Tashkeel
    .replace(/[\u064B-\u065F\u0670]/g, "")
    // Normalize Alefs
    .replace(/[أإآٱ]/g, "ا")
    // Normalize Teh Marbuta
    .replace(/ة/g, "ه")
    // Normalize Alef Maksura
    .replace(/ى/g, "ي")
    // Normalize Hamzas
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ء/g, "")
    // Replace multiple spaces
    .replace(/\s+/g, " ");
}

function getNameTokens(name: string): string[] {
  return (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, " ")
    .split(/\s+/)
    .filter(t => t.length > 1);
}

function areDoctorNamesSimilar(name1: string, name2: string): boolean {
  if (!name1 || !name2) return false;
  const n1 = normalizeName(name1);
  const n2 = normalizeName(name2);
  if (n1 === n2 || n1.includes(n2) || n2.includes(n1)) return true;

  const t1 = new Set(getNameTokens(name1));
  const t2 = new Set(getNameTokens(name2));
  let common = 0;
  for (const t of t1) {
    if (t2.has(t)) common++;
  }
  return common >= 2;
}

const COLLATERAL_CONFLICT_BARE_IDS = new Set([
  "238", "258", "272", "274", "277", "295", "3113", "347", "366", "404", "407", "410", "608", "616", "625"
]);

const CACHED_DELETED_KEYS = new Set<string>();
const COMPOSITE_TOMBSTONES_BY_ID = new Map<string, Set<string>>();

function updateCachedDeletedKeys(keys: Iterable<string>) {
  CACHED_DELETED_KEYS.clear();
  COMPOSITE_TOMBSTONES_BY_ID.clear();
  for (const rawKey of keys) {
    if (!rawKey) continue;
    const key = String(rawKey).trim();
    if (!key) continue;
    if (COLLATERAL_CONFLICT_BARE_IDS.has(key)) continue;

    CACHED_DELETED_KEYS.add(key);
    const normK = normalizeId(key);
    if (normK) CACHED_DELETED_KEYS.add(normK);

    if (key.includes("_")) {
      const [kId, ...rest] = key.split("_");
      const kName = rest.join("_").trim().toLowerCase();
      const normKId = normalizeId(kId);
      if (!COMPOSITE_TOMBSTONES_BY_ID.has(normKId)) COMPOSITE_TOMBSTONES_BY_ID.set(normKId, new Set());
      COMPOSITE_TOMBSTONES_BY_ID.get(normKId)!.add(kName);
      if (kId !== normKId) {
        if (!COMPOSITE_TOMBSTONES_BY_ID.has(kId)) COMPOSITE_TOMBSTONES_BY_ID.set(kId, new Set());
        COMPOSITE_TOMBSTONES_BY_ID.get(kId)!.add(kName);
      }
    }
  }
}

function isDoctorDeleted(cleanId: string, name: string, araName?: string): boolean {
  if (CACHED_DELETED_KEYS.size === 0) return false;

  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(name);
  const araKey = araName ? normalizeArabic(araName) : "";

  // 1. Direct composite match (ID + Name)
  if (idKey && nameKey && CACHED_DELETED_KEYS.has(`${idKey}_${nameKey}`)) return true;
  if (cleanId && nameKey && CACHED_DELETED_KEYS.has(`${cleanId}_${nameKey}`)) return true;
  if (idKey && araKey && CACHED_DELETED_KEYS.has(`${idKey}_${araKey}`)) return true;

  // 2. Direct full name match
  if (nameKey && CACHED_DELETED_KEYS.has(nameKey)) return true;
  if (araKey && CACHED_DELETED_KEYS.has(araKey)) return true;

  // 3. ID match with collateral conflict protection
  if ((idKey && CACHED_DELETED_KEYS.has(idKey)) || (cleanId && CACHED_DELETED_KEYS.has(cleanId))) {
    const compNames = COMPOSITE_TOMBSTONES_BY_ID.get(idKey) || COMPOSITE_TOMBSTONES_BY_ID.get(cleanId);
    if (compNames && compNames.size > 0) {
      let matchesTombstone = false;
      for (const compName of compNames) {
        if (compName === nameKey || (araKey && compName === araKey) || areDoctorNamesSimilar(name, compName)) {
          matchesTombstone = true;
          break;
        }
      }
      if (!matchesTombstone) {
        return false; // Protect active physician from collateral duplicate tombstone!
      }
    }
    return true;
  }

  return false;
}

function searchDoctors(query: string, maxResults = 20): any[] {
  ensureBaseDoctorsInitialized();
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) return [];

  const normQuery = normalizeArabic(cleanQuery);
  const normIdQuery = normalizeId(cleanQuery);

  // Exact ID match check first (O(1))
  if (normIdQuery && DOCTORS_BY_ID_MAP.has(normIdQuery)) {
    const exact = DOCTORS_BY_ID_MAP.get(normIdQuery);
    if (exact && !isDoctorDeleted(exact.id, exact.name, exact.arabicName)) {
      const rest = PREINDEXED_SEARCH_DATABASE
        .filter(item => item.doc !== exact && !isDoctorDeleted(item.doc.id, item.doc.name, item.doc.arabicName) && matchesItemTerms(item, normQuery))
        .map(i => i.doc)
        .slice(0, maxResults - 1);
      return [exact, ...rest];
    }
  }

  const terms = normQuery.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const scored: { doc: any; score: number }[] = [];

  for (let i = 0; i < PREINDEXED_SEARCH_DATABASE.length; i++) {
    const item = PREINDEXED_SEARCH_DATABASE[i];
    if (isDoctorDeleted(item.doc.id, item.doc.name, item.doc.arabicName)) continue;
    let score = 0;

    // Direct ID score
    if (normIdQuery && item.normId === normIdQuery) {
      score += 1000;
    } else if (normIdQuery && item.normId.startsWith(normIdQuery)) {
      score += 500;
    } else if (normIdQuery && item.normId.includes(normIdQuery)) {
      score += 200;
    }

    // Name score
    if (item.normName === normQuery || item.normAra === normQuery) {
      score += 400;
    } else if (item.normName.startsWith(normQuery) || item.normAra.startsWith(normQuery)) {
      score += 300;
    }

    // Check term matches
    const matchesAllTerms = terms.every(term =>
      item.normId.includes(term) ||
      item.normName.includes(term) ||
      item.normAra.includes(term) ||
      item.normDept.includes(term) ||
      item.normMob.includes(term)
    );

    if (matchesAllTerms) {
      score += 100;
      scored.push({ doc: item.doc, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map(s => s.doc).slice(0, maxResults);
}

function matchesItemTerms(item: any, normQuery: string): boolean {
  const terms = normQuery.split(/\s+/).filter(Boolean);
  return terms.every(term =>
    item.normId.includes(term) ||
    item.normName.includes(term) ||
    item.normAra.includes(term) ||
    item.normDept.includes(term) ||
    item.normMob.includes(term)
  );
}

function matchesDoctor(doctor: any, query: string): boolean {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) return false;

  const normQuery = normalizeArabic(cleanQuery);
  const normIdQuery = normalizeId(cleanQuery);
  const terms = normQuery.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return false;

  const normId = normalizeId(doctor.id).toLowerCase();
  const normName = normalizeName(doctor.name).toLowerCase();
  const normArabic = normalizeArabic(doctor.arabicName).toLowerCase();
  const normDept = (doctor.department || "").trim().toLowerCase();
  const normMob = (doctor.mobileNumber || "").trim().toLowerCase();

  if (normIdQuery && normId === normIdQuery) return true;

  return terms.every(term => {
    return (
      normId.includes(term) ||
      normName.includes(term) ||
      normArabic.includes(term) ||
      normDept.includes(term) ||
      normMob.includes(term)
    );
  });
}

function initPrecompiledPhones() {
  for (const [code, phone] of Object.entries(PRECOMPILED_CODE_PHONES)) {
    mobileNumbersByCodeMap.set(normalizeId(code), phone);
  }
  for (const [name, phone] of Object.entries(PRECOMPILED_NAME_PHONES)) {
    mobileNumbersByNameMap.set(normalizeName(name), phone);
  }
  console.log(`[Elite Server] Instantly mapped ${mobileNumbersByCodeMap.size} physician mobile numbers from pre-compiled cache.`);
}

// Department mapping utility
import { normalizeSpecialty, CANONICAL_SPECIALTIES, NEPHROLOGY_DOCTOR_IDS } from "./src/data/specialties.js";
import { resolveEnrichedCheckInDepartment } from "./src/services/checkinEnrichment.js";

// Department mapping utility utilizing canonical 15-specialty hospital taxonomy
function normalizeDepartment(dept: string): string {
  const norm = normalizeSpecialty(dept);
  return norm.department;
}

let NORMALIZED_DOCTORS_DATABASE: any[] = [];

// Clean department utility from our check-in analysis
function cleanDepartment(dept: string): string {
  const norm = normalizeSpecialty(dept);
  return norm.department;
}

function compareDoctorIds(idA: string, idB: string): number {
  const cleanA = (idA || "").trim().replace(/^(emp\.|emp)/i, "");
  const cleanB = (idB || "").trim().replace(/^(emp\.|emp)/i, "");
  const numA = Number(cleanA);
  const numB = Number(cleanB);

  if (!isNaN(numA) && !isNaN(numB)) {
    return numA - numB;
  }
  if (!isNaN(numA)) return -1;
  if (!isNaN(numB)) return 1;
  return cleanA.localeCompare(cleanB, undefined, { numeric: true, sensitivity: "base" });
}

function indexDoctorsList(doctors: any[]) {
  DOCTORS_BY_ID_MAP.clear();
  DOCTORS_BY_NAME_MAP.clear();
  PREINDEXED_SEARCH_DATABASE = [];

  // Filter ONLY active doctors (exclude inactive or non-canonical departments, or deleted doctors)
  const activeOnly = doctors.map(d => {
    const cleanId = (d.id || "").toString().trim().replace(/^(emp\.|emp)/i, "");
    let rawDept = d.department || "";
    if (cleanId === "347" || d.name === "kareem Mohamed Abdelkader Mohamed" || rawDept === "Rad Coordinator" || rawDept.toLowerCase().includes("rad coordinator")) {
      rawDept = "Radiology";
    } else if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
      rawDept = "Nephrology";
    }
    const norm = normalizeSpecialty(rawDept);
    return {
      ...d,
      id: cleanId,
      department: norm.department,
      isActive: norm.active && d.isActive !== false
    };
  }).filter(d => {
    if (!d.isActive) return false;
    if (isDoctorDeleted(d.id, d.name, d.arabicName)) return false;
    return true;
  });

  NORMALIZED_DOCTORS_DATABASE = activeOnly.sort((a, b) => compareDoctorIds(a.id, b.id));

  for (let i = 0; i < NORMALIZED_DOCTORS_DATABASE.length; i++) {
    const d = NORMALIZED_DOCTORS_DATABASE[i];
    const normId = normalizeId(d.id);
    const normName = normalizeName(d.name);
    const normAra = normalizeArabic(d.arabicName || "");
    const normDept = (d.department || "").trim().toLowerCase();
    const normMob = (d.mobileNumber || "").trim();

    if (normId) {
      DOCTORS_BY_ID_MAP.set(normId, d);
      DOCTORS_BY_ID_MAP.set(d.id.trim().toLowerCase(), d);
    }
    if (normName) DOCTORS_BY_NAME_MAP.set(normName, d);
    if (normAra) DOCTORS_BY_NAME_MAP.set(normAra, d);

    PREINDEXED_SEARCH_DATABASE.push({
      doc: d,
      normId,
      normName,
      normAra,
      normDept,
      normMob
    });
  }
}

function sanitizeLingeringDeletedDoctors() {
  try {
    const rawDeletedList = readDeletedDoctorsLocal();
    // 1. Purge known collateral duplicate bare IDs that belong to active doctors
    const cleanedDeletedList = rawDeletedList.filter(k => !COLLATERAL_CONFLICT_BARE_IDS.has(k));
    if (cleanedDeletedList.length !== rawDeletedList.length) {
      console.log(`[Elite Server] Purged ${rawDeletedList.length - cleanedDeletedList.length} collateral bare ID tombstones.`);
      writeDeletedDoctorsLocal(cleanedDeletedList);
    }
    updateCachedDeletedKeys(cleanedDeletedList);

    const deletedKeys = new Set(cleanedDeletedList.map(k => normalizeId(k) || k));
    const localCustom = readCustomDoctorsLocal();
    const cleanedCustom = localCustom.filter(d => {
      const idKey = normalizeId(d.id);
      const origKey = normalizeId(d.originalId || "");
      const nameKey = normalizeName(d.name);
      if (idKey && nameKey && deletedKeys.has(`${idKey}_${nameKey}`)) return false;
      if (nameKey && deletedKeys.has(nameKey)) return false;
      if (deletedKeys.has(idKey) || deletedKeys.has(d.id.trim())) {
        const compTombstones = cleanedDeletedList.filter(k => k.startsWith(`${idKey}_`));
        if (compTombstones.length > 0) {
          const isDocTombstoned = compTombstones.some(ck => {
            const compName = ck.slice(idKey.length + 1);
            return compName === nameKey || areDoctorNamesSimilar(d.name, compName);
          });
          if (!isDocTombstoned) return true; // keep
        }
        return false;
      }
      if (origKey && deletedKeys.has(origKey)) return false;
      return true;
    });
    if (cleanedCustom.length !== localCustom.length) {
      console.log(`[Elite Server] Sanitized custom_doctors.json: removed ${localCustom.length - cleanedCustom.length} lingering deleted doctors.`);
      writeCustomDoctorsLocal(cleanedCustom);
    }
  } catch (err) {
    console.error("[Elite Server] Error sanitizing lingering deleted doctors:", err);
  }
}

// Lazily initialize the in-memory doctor database on first doctor/check-in access
// (avoids wasting Fluid Active CPU on cold starts for webhooks, prayer dispatch, or doctor-calls)
let baseDoctorsInitialized = false;
function ensureBaseDoctorsInitialized() {
  if (baseDoctorsInitialized) return;
  baseDoctorsInitialized = true;
  initPrecompiledPhones();
  updateCachedDeletedKeys(readDeletedDoctorsLocal());
  sanitizeLingeringDeletedDoctors();
  indexDoctorsList(COMPILED_DOCTORS);
  console.log(`[Elite Server] Lazily initialized ${NORMALIZED_DOCTORS_DATABASE.length} doctors into memory.`);
}

let doctorsRefreshPromise: Promise<void> | null = null;
let lastDoctorsRefreshTime = 0; // Set to 0 so the initial delta sync runs on first doctor directory access
const DOCTORS_REFRESH_TTL = 5 * 60 * 1000; // 5-minute in-memory TTL (invalidated immediately on any write)

async function loadEnrichedDoctorsDatabase(force = false): Promise<void> {
  ensureBaseDoctorsInitialized();
  const now = Date.now();
  if (!force && NORMALIZED_DOCTORS_DATABASE.length > 0 && (now - lastDoctorsRefreshTime < DOCTORS_REFRESH_TTL)) {
    return;
  }
  if (doctorsRefreshPromise) {
    return doctorsRefreshPromise;
  }

  doctorsRefreshPromise = (async () => {
    try {
      // Parallel delta fetch from Supabase (small delta tables: custom doctors, phones, deletions)
      const [deletedKeys, customPhones] = await Promise.all([
        loadDeletedDoctorsKeys(),
        loadCustomDoctorsPhones(),
      ]);
      updateCachedDeletedKeys(deletedKeys);
      const customDocs = await loadCustomDoctors(deletedKeys);

      const doctorMap = new Map<string, any>();

      // 1. Seed with base compiled doctors (Active canonical only)
      COMPILED_DOCTORS.forEach(doc => {
        const cleanId = doc.id.trim().replace(/^(emp\.|emp)/i, "");
        if (isDoctorDeleted(cleanId, doc.name, doc.arabicName)) return;
        const norm = normalizeSpecialty(doc.department || "");
        if (!norm.active) return; // Skip filtered out / inactive records
        const idKey = normalizeId(cleanId);
        const nameKey = normalizeName(doc.name);
        const mob = customPhones[idKey] || doc.mobileNumber || mobileNumbersByCodeMap.get(idKey) || mobileNumbersByNameMap.get(nameKey) || "";
        const mapKey = `${idKey}___${nameKey}`;
        doctorMap.set(mapKey, {
          ...doc,
          id: cleanId,
          department: norm.department,
          mobileNumber: mob,
          isActive: true,
        });
      });

      // 2. Safely sync active records from Supabase doctors table if available
      const supabase = getSupabase();
      if (supabase) {
        try {
          const supabaseDoctors = await fetchAllRowsFromSupabase("doctors", (q) => q.eq("is_active", true));
          if (supabaseDoctors && supabaseDoctors.length > 0) {
            for (const sDoc of supabaseDoctors) {
              const cleanId = sDoc.id.trim().replace(/^(emp\.|emp)/i, "");
              if (isDoctorDeleted(cleanId, sDoc.name, sDoc.arabic_name)) continue;
              let rawDept = sDoc.department || "";
              if (cleanId === "347" || sDoc.name === "kareem Mohamed Abdelkader Mohamed" || rawDept.toLowerCase().includes("rad coordinator")) {
                rawDept = "Radiology";
              } else if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
                rawDept = "Nephrology";
              }
              const norm = normalizeSpecialty(rawDept);
              if (!norm.active) continue; // Skip non-canonical / inactive records
              const idKey = normalizeId(cleanId);
              const nameKey = normalizeName(sDoc.name);
              const mob = sDoc.mobile_number || customPhones[idKey] || mobileNumbersByCodeMap.get(idKey) || "";
              const mapKey = `${idKey}___${nameKey}`;
              doctorMap.set(mapKey, {
                id: cleanId,
                name: sDoc.name,
                arabicName: sDoc.arabic_name || sDoc.name,
                department: norm.department,
                mobileNumber: mob,
                isActive: true,
              });
            }
          }
        } catch (err) {
          console.error("[Supabase] Error delta-reading active doctors table:", err);
        }
      }

      // 3. Apply custom doctors overrides with strict duplicate & ghost eviction
      customDocs.forEach(cDoc => {
        const cleanId = cDoc.id.trim().replace(/^(emp\.|emp)/i, "");
        if (isDoctorDeleted(cleanId, cDoc.name, cDoc.arabicName)) return;
        let cDept = cDoc.department || "";
        if (cleanId === "347" || cDoc.name === "kareem Mohamed Abdelkader Mohamed" || cDept.toLowerCase().includes("rad coordinator")) {
          cDept = "Radiology";
        } else if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
          cDept = "Nephrology";
        }
        const norm = normalizeSpecialty(cDept);
        if (cDoc.isActive === false || !norm.active) return;
        const idKey = normalizeId(cleanId);
        const nameKey = normalizeName(cDoc.name);
        const origIdKey = cDoc.originalId ? normalizeId(cDoc.originalId) : "";
        const origNameKey = cDoc.originalName ? normalizeName(cDoc.originalName) : "";

        // Remove previous versions of this doctor from doctorMap so edits never duplicate or resurrect
        for (const [key, existing] of Array.from(doctorMap.entries())) {
          const exIdKey = normalizeId(existing.id);
          const exNameKey = normalizeName(existing.name);
          
          if (origIdKey && origNameKey && exIdKey === origIdKey && exNameKey === origNameKey) {
            doctorMap.delete(key);
            continue;
          }
          if (origIdKey && exIdKey === origIdKey && (!origNameKey || exNameKey === origNameKey || exNameKey === nameKey)) {
            doctorMap.delete(key);
            continue;
          }
          if (exIdKey === idKey && (exNameKey === nameKey || !cDoc.originalId)) {
            doctorMap.delete(key);
            continue;
          }
        }

        const mob = cDoc.mobileNumber || customPhones[idKey] || mobileNumbersByCodeMap.get(idKey) || "";
        const mapKey = `${idKey}___${nameKey}`;
        doctorMap.set(mapKey, {
          id: cleanId,
          name: cDoc.name,
          arabicName: cDoc.arabicName || cDoc.name,
          department: norm.department,
          mobileNumber: mob,
          isActive: true,
          originalId: cDoc.originalId || "",
          originalName: cDoc.originalName || "",
        });
      });

      // 4. Update global indexes in memory
      const updatedList = Array.from(doctorMap.values());
      indexDoctorsList(updatedList);
      lastDoctorsRefreshTime = Date.now();
      console.log(`[Elite Server] Delta-synced unified doctors database (${NORMALIZED_DOCTORS_DATABASE.length} physicians).`);
    } catch (err) {
      console.error("[Elite Server] Error in loadEnrichedDoctorsDatabase delta sync:", err);
    } finally {
      doctorsRefreshPromise = null;
    }
  })();

  return doctorsRefreshPromise;
}

// Interface definitions
interface CheckIn {
  id: string;
  doctorName: string;
  doctorArabicName: string;
  department: string;
  shifts: string[];
  timestamp: string;
  mobileNumber?: string;
}

function enrichCheckIn(c: CheckIn): CheckIn {
  if (!c) return c;
  ensureBaseDoctorsInitialized();
  const cleanId = (c.id || "").trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(c.doctorName || "");

  // Look up doctor from authoritative memory index (O(1))
  const doc = (idKey ? DOCTORS_BY_ID_MAP.get(idKey) : null) ||
              (nameKey ? DOCTORS_BY_NAME_MAP.get(nameKey) : null) ||
              (cleanId ? DOCTORS_BY_ID_MAP.get(cleanId.toLowerCase()) : null);

  const hasArabicChars = (str?: string) => Boolean(str && /[\u0600-\u06FF]/.test(str));

  // 1. Resolve Arabic name:
  // If doctor in registry has authentic Arabic characters, and check-in's arabic name either lacks Arabic chars
  // or was just identical to English name, always prioritize the registry's authentic Arabic name!
  let resolvedArabicName = (c.doctorArabicName || "").trim();
  if (doc?.arabicName && hasArabicChars(doc.arabicName)) {
    if (!hasArabicChars(resolvedArabicName) || resolvedArabicName.toLowerCase() === (c.doctorName || "").toLowerCase()) {
      resolvedArabicName = doc.arabicName;
    }
  } else if (!resolvedArabicName && doc?.arabicName) {
    resolvedArabicName = doc.arabicName;
  }

  // 2. Resolve Mobile phone number:
  let resolvedMobile = (c.mobileNumber || "").trim();
  if (!resolvedMobile || resolvedMobile === "N/A" || resolvedMobile === "undefined") {
    resolvedMobile = (doc?.mobileNumber || "").trim() ||
                     (idKey ? (mobileNumbersByCodeMap.get(idKey) || "").trim() : "") ||
                     (nameKey ? (mobileNumbersByNameMap.get(nameKey) || "").trim() : "") ||
                     "";
  }

  // 3. Resolve Specialty / Department (never overwrite explicit check-in specialty with stale static compiledDoctors)
  const resolvedDept = resolveEnrichedCheckInDepartment({
    cleanId,
    doctorName: c.doctorName,
    checkinDepartment: c.department,
    registryDepartment: doc?.department
  });

  return {
    ...c,
    id: cleanId || c.id,
    doctorName: doc?.name || c.doctorName,
    doctorArabicName: resolvedArabicName || c.doctorArabicName,
    department: resolvedDept,
    mobileNumber: resolvedMobile || ""
  };
}

const app = express();
const PORT = 3000;

// Vercel Edge automatically applies Brotli/Gzip; skip Node.js CPU compression on Vercel to save Fluid Active CPU
if (!process.env.VERCEL) {
  app.use(compression());
}
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Local fallback data initialization
function ensureLocalData() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(CHECKINS_FILE)) {
    fs.writeFileSync(CHECKINS_FILE, JSON.stringify([], null, 2), "utf-8");
  }
}

function readCheckInsLocal(): CheckIn[] {
  try {
    ensureLocalData();
    if (fs.existsSync(CHECKINS_FILE)) {
      const data = fs.readFileSync(CHECKINS_FILE, "utf-8");
      return JSON.parse(data);
    }
  } catch (error) {
    console.error("Error reading local checkins file:", error);
  }
  return [];
}

function writeCheckInsLocal(checkins: CheckIn[]) {
  try {
    ensureLocalData();
    fs.writeFileSync(CHECKINS_FILE, JSON.stringify(checkins, null, 2), "utf-8");
  } catch (error) {
    console.error("Error writing local checkins file:", error);
  }
}

function getEgyptParts(timestampStr: string) {
  const d = new Date(timestampStr);
  if (isNaN(d.getTime())) {
    throw new Error("Invalid date");
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const year = parseInt(parts.find(p => p.type === "year")?.value || "0", 10);
  const month = parseInt(parts.find(p => p.type === "month")?.value || "0", 10);
  const day = parseInt(parts.find(p => p.type === "day")?.value || "0", 10);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const second = parseInt(parts.find(p => p.type === "second")?.value || "0", 10);
  return { year, month, day, hour, minute, second };
}

function getEgyptDateStr(timestampStr: string): string {
  try {
    const parts = getEgyptParts(timestampStr);
    let utcTime = Date.UTC(parts.year, parts.month - 1, parts.day);
    // Inputs added after 7 PM are considered next day's input
    if (parts.hour >= 19) {
      utcTime += 24 * 60 * 60 * 1000;
    }
    const targetDate = new Date(utcTime);
    const y = targetDate.getUTCFullYear();
    const m = String(targetDate.getUTCMonth() + 1).padStart(2, "0");
    const d = String(targetDate.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  } catch (err) {
    try {
      return new Date(timestampStr).toISOString().split('T')[0];
    } catch (e) {
      return new Date().toISOString().split('T')[0];
    }
  }
}

function getEgyptResetTime(timestampStr: string): Date {
  try {
    const targetDateStr = getEgyptDateStr(timestampStr);
    const [yearStr, monthStr, dayStr] = targetDateStr.split("-");
    const utcYear = parseInt(yearStr, 10);
    const utcMonth = parseInt(monthStr, 10) - 1;
    const utcDay = parseInt(dayStr, 10);

    const checkinDate = new Date(timestampStr);
    const tzString = checkinDate.toLocaleString("en-US", { timeZone: "Africa/Cairo", timeZoneName: "longOffset" });
    const offsetMatch = tzString.match(/GMT([+-])(\d+)(?::(\d+))?/);
    let offsetMinutes = 120; // fallback to UTC+2
    if (offsetMatch) {
      const sign = offsetMatch[1] === "+" ? 1 : -1;
      const hours = parseInt(offsetMatch[2], 10);
      const mins = offsetMatch[3] ? parseInt(offsetMatch[3], 10) : 0;
      offsetMinutes = sign * (hours * 60 + mins);
    }

    // Reset daily sheets at 6:30 PM (18:30:00) of the target day
    const localResetUTC = Date.UTC(utcYear, utcMonth, utcDay, 18, 30, 0);
    return new Date(localResetUTC - (offsetMinutes * 60 * 1000));
  } catch (err) {
    console.error("Error in getEgyptResetTime, falling back:", err);
    const d = new Date();
    d.setUTCHours(18, 30, 0, 0);
    return d;
  }
}

let lastCleanupCheckTime = 0;
const CLEANUP_CHECK_INTERVAL_MS = 60000; // Check at most once per 60 seconds

async function cleanupExpiredCheckIns(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastCleanupCheckTime < CLEANUP_CHECK_INTERVAL_MS) {
    return;
  }
  lastCleanupCheckTime = nowMs;

  try {
    const list = await readCheckInsRaw();
    const now = new Date();
    const expiredCheckins: CheckIn[] = [];
    
    for (const c of list) {
      const resetTime = getEgyptResetTime(c.timestamp);
      if (now >= resetTime) {
        expiredCheckins.push(c);
      }
    }
    
    if (expiredCheckins.length > 0) {
      console.log(`[Elite Server] Auto-resetting ${expiredCheckins.length} expired daily check-ins at 6:30 PM Egypt Time:`, expiredCheckins.map(c => c.id));
      await Promise.all(
        expiredCheckins.map(async (c) => {
          try {
            // Make sure it is included in the weekly sheet before deleting
            await addWeeklyCheckIn(c);
            await deleteCheckIn(c.id);
          } catch (err) {
            console.error(`[Elite Server] Failed to archive and clear expired check-in ${c.id}:`, err);
          }
        })
      );
    }
  } catch (err) {
    console.error("Error in cleanupExpiredCheckIns:", err);
  }
}

const CHECKIN_SLIM_COLUMNS = "doctor_id,doctor_name,doctor_arabic_name,department,shifts,mobile_number,checkin_timestamp,checkin_date";

let checkinsCache: CheckIn[] | null = null;
let lastCheckinsFetchTime = 0;
const CHECKINS_CACHE_TTL = 8000; // 8 seconds cache (invalidated immediately on any write)

function invalidateCheckinsCache() {
  checkinsCache = null;
  lastCheckinsFetchTime = 0;
}

// Low-level read check-ins helper that queries Supabase directly first, with local backup sync
async function readCheckInsRaw(): Promise<CheckIn[]> {
  const now = Date.now();
  if (checkinsCache && (now - lastCheckinsFetchTime < CHECKINS_CACHE_TTL)) {
    return checkinsCache;
  }

  const supabase = getSupabase();
  if (supabase) {
    try {
      // Fetch active checkins with slim column projection across pagination limits
      const data = await fetchAllRowsFromSupabase(
        "checkins",
        (q) => q.order("checkin_timestamp", { ascending: false }),
        CHECKIN_SLIM_COLUMNS
      );

      if (Array.isArray(data)) {
        const mapped: CheckIn[] = data.map((row: any) => ({
          id: row.doctor_id,
          doctorName: row.doctor_name,
          doctorArabicName: row.doctor_arabic_name || row.doctor_name,
          department: row.department,
          shifts: Array.isArray(row.shifts) ? row.shifts : [],
          timestamp: row.checkin_timestamp,
          mobileNumber: row.mobile_number || "",
        }));

        if (process.env.VERCEL) {
          // On Vercel, Supabase is the persistent source of truth; skip ephemeral /tmp read-merge-write CPU overhead
          checkinsCache = mapped;
          lastCheckinsFetchTime = Date.now();
          return mapped;
        }

        // Merge with local records so local checkins are never lost if Supabase is partially synced
        const local = readCheckInsLocal();
        const mergedMap = new Map<string, CheckIn>();
        for (const c of local) {
          if (c && c.id) mergedMap.set(c.id.toLowerCase().trim(), c);
        }
        for (const c of mapped) {
          if (c && c.id) mergedMap.set(c.id.toLowerCase().trim(), c);
        }
        const merged = Array.from(mergedMap.values());
        writeCheckInsLocal(merged);
        checkinsCache = merged;
        lastCheckinsFetchTime = Date.now();
        return merged;
      }
    } catch (err: any) {
      console.error("[Supabase] readCheckInsRaw failed, falling back to local:", err);
    }
  }
  const local = readCheckInsLocal();
  checkinsCache = local;
  lastCheckinsFetchTime = Date.now();
  return local;
}

// Fetch all checkins (asynchronous cloud/local) with auto-reset filter for 6:30 PM Egypt Time
async function readCheckIns(): Promise<CheckIn[]> {
  ensureBaseDoctorsInitialized();
  const list = await readCheckInsRaw();
  const now = new Date();

  // Filter out any expired check-ins based on 6:30 PM Egypt Time reset rule
  const validList = list.filter(c => {
    try {
      const resetTime = getEgyptResetTime(c.timestamp);
      return now < resetTime;
    } catch (e) {
      return true; // Keep if there's an error parsing
    }
  });

  // If there are expired ones, clean them up in the background
  if (validList.length < list.length) {
    const expiredList = list.filter(c => {
      try {
        const resetTime = getEgyptResetTime(c.timestamp);
        return now >= resetTime;
      } catch (e) {
        return false;
      }
    });
    // Trigger async deletion
    Promise.all(expiredList.map(c => deleteCheckIn(c.id))).catch(err => {
      console.error("Async delete expired check-ins failed:", err);
    });
  }

  // Always return normalized department names and map details for the canonical physicians
  return validList
    .map(c => {
      let id = c.id.replace(/^(emp\.|emp)/i, "");
      const cleanIdKey = normalizeId(id);
      const nameKey = normalizeName(c.doctorName);
      const masterDoc = DOCTORS_BY_ID_MAP.get(cleanIdKey) || DOCTORS_BY_NAME_MAP.get(nameKey);
      let dept = masterDoc?.department || c.department;
      
      if (NEPHROLOGY_DOCTOR_IDS.has(id)) {
        dept = "Nephrology";
      } else if (c.doctorName === "Amr Mohamed Sabry" || id === "201") {
        id = "201";
        dept = "Physical Medicine";
      } else if (c.doctorName === "Beshoy Nagy Farag Gerges" || id === "2310") {
        dept = "Physical Medicine";
      } else if (c.doctorName === "Omar Ahmed Osama Ebrahim" || id === "2120") {
        dept = "Internal Medicine";
      } else if (c.doctorName === "Abdelrahman Mahmoud Bassyoni Mohamed" || id === "2956") {
        dept = "Radiology";
      } else if (id === "347" || (c.doctorName && c.doctorName.toLowerCase().includes("kareem mohamed abdelkader"))) {
        dept = "Radiology";
      } else if (c.doctorName === "Moustafa Mohamed Mahmoud AbdelMagid" || id === "3365") {
        dept = "Pediatrics";
      } else if (c.doctorName === "Amany Mansour Elsayed Mohamed" || id === "724") {
        dept = "Nephrology";
      }

      const mobileNumber = c.mobileNumber || mobileNumbersByCodeMap.get(cleanIdKey) || mobileNumbersByNameMap.get(nameKey) || "";

      return {
        ...c,
        id,
        department: normalizeDepartment(dept),
        mobileNumber
      };
    })
    .filter(c => c.id.toLowerCase().trim() !== "emp");
}

// Custom Doctors Phones local storage and Supabase persistence helpers
const CUSTOM_DOCTORS_PHONES_FILE = path.join(DATA_DIR, "custom_doctors_phones.json");

function ensureCustomPhonesLocal() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(CUSTOM_DOCTORS_PHONES_FILE)) {
    fs.writeFileSync(CUSTOM_DOCTORS_PHONES_FILE, JSON.stringify({}, null, 2), "utf-8");
  }
}

function readCustomPhonesLocal(): Record<string, string> {
  try {
    ensureCustomPhonesLocal();
    if (fs.existsSync(CUSTOM_DOCTORS_PHONES_FILE)) {
      const data = fs.readFileSync(CUSTOM_DOCTORS_PHONES_FILE, "utf-8");
      return JSON.parse(data);
    }
  } catch (error) {
    console.error("Error reading local custom phones file:", error);
  }
  return {};
}

function writeCustomPhonesLocal(phones: Record<string, string>) {
  try {
    ensureCustomPhonesLocal();
    fs.writeFileSync(CUSTOM_DOCTORS_PHONES_FILE, JSON.stringify(phones, null, 2), "utf-8");
  } catch (error) {
    console.error("Error writing local custom phones file:", error);
  }
}

async function loadCustomDoctorsPhones(): Promise<Record<string, string>> {
  const phones = readCustomPhonesLocal();
  const supabase = getSupabase();
  if (supabase) {
    try {
      const data = await fetchAllRowsFromSupabase("custom_doctor_phones");
      if (data && data.length > 0) {
        data.forEach((row: any) => {
          if (row.id && row.mobile_number) {
            phones[normalizeId(row.id)] = row.mobile_number;
          }
        });
        writeCustomPhonesLocal(phones);
      }
    } catch (err: any) {
      console.error("[Supabase] loadCustomDoctorsPhones failed, using local fallback:", err);
    }
  }
  return phones;
}

async function saveCustomDoctorPhone(id: string, mobileNumber: string): Promise<void> {
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(cleanId);
  
  // Update global lookup maps
  mobileNumbersByCodeMap.set(idKey, mobileNumber);
  
  // Update NORMALIZED_DOCTORS_DATABASE in memory
  const docInDb = NORMALIZED_DOCTORS_DATABASE.find(d => normalizeId(d.id) === idKey || normalizeName(d.name) === nameKey);
  if (docInDb) {
    docInDb.mobileNumber = mobileNumber;
  }

  // Update local file
  const localPhones = readCustomPhonesLocal();
  localPhones[idKey] = mobileNumber;
  writeCustomPhonesLocal(localPhones);

  // Update Supabase immediately with cascading updates
  const supabase = getSupabase();
  if (supabase) {
    try {
      await Promise.all([
        supabase.from("custom_doctor_phones").upsert({
          id: cleanId,
          mobile_number: mobileNumber,
          updated_at: new Date().toISOString(),
        }, { onConflict: "id" }),
        supabase.from("doctors").update({ mobile_number: mobileNumber, updated_at: new Date().toISOString() }).eq("id", cleanId),
        supabase.from("checkins").update({ mobile_number: mobileNumber }).or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`),
        supabase.from("monthly_checkins").update({ mobile_number: mobileNumber }).or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`)
      ]);
    } catch (err) {
      console.error("[Supabase] saveCustomDoctorPhone failed:", err);
    }
  }

  // Update in-memory daily check-in phone if active
  const dailyCheckins = readCheckInsLocal();
  let dailyPhoneChanged = false;
  for (const c of dailyCheckins) {
    if (normalizeId(c.id) === idKey || (nameKey && normalizeName(c.doctorName) === nameKey)) {
      c.mobileNumber = mobileNumber;
      dailyPhoneChanged = true;
    }
  }
  if (dailyPhoneChanged) writeCheckInsLocal(dailyCheckins);

  // Update in-memory and local monthly check-in phone
  const monthlyCheckins = readMonthlyCheckInsLocal();
  let monthlyPhoneChanged = false;
  for (const c of monthlyCheckins) {
    if (normalizeId(c.id) === idKey || (nameKey && normalizeName(c.doctorName) === nameKey)) {
      c.mobileNumber = mobileNumber;
      monthlyPhoneChanged = true;
    }
  }
  if (monthlyPhoneChanged) writeMonthlyCheckInsLocal(monthlyCheckins);

  // Update custom_doctors.json so persistent custom doctor store stays in sync
  const localCustom = readCustomDoctorsLocal();
  const targetDoc = localCustom.find(d => normalizeId(d.id) === idKey || (nameKey && normalizeName(d.name) === nameKey));
  if (targetDoc) {
    targetDoc.mobileNumber = mobileNumber;
    writeCustomDoctorsLocal(localCustom);
  }

  // Invalidate in-memory caches immediately
  invalidateCheckinsCache();
  invalidateMonthlyCache();
  lastDoctorsRefreshTime = 0;
  doctorsRefreshPromise = null;

  // Re-synchronize the unified doctors database with force=true
  await loadEnrichedDoctorsDatabase(true);
}

// Custom Doctors persistent store helpers
interface CustomDoctorRecord {
  id: string;
  name: string;
  arabicName: string;
  department: string;
  mobileNumber: string;
  originalId?: string;
  originalName?: string;
  updatedAt?: string;
  isActive?: boolean;
}

function ensureCustomDoctorsLocal() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(CUSTOM_DOCTORS_FILE)) {
    fs.writeFileSync(CUSTOM_DOCTORS_FILE, JSON.stringify([], null, 2), "utf-8");
  }
}

function ensureDeletedDoctorsLocal() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DELETED_DOCTORS_FILE)) {
    fs.writeFileSync(DELETED_DOCTORS_FILE, JSON.stringify([], null, 2), "utf-8");
  }
}

function readCustomDoctorsLocal(): CustomDoctorRecord[] {
  try {
    ensureCustomDoctorsLocal();
    if (fs.existsSync(CUSTOM_DOCTORS_FILE)) {
      const data = fs.readFileSync(CUSTOM_DOCTORS_FILE, "utf-8");
      return JSON.parse(data);
    }
  } catch (error) {
    console.error("Error reading local custom doctors file:", error);
  }
  return [];
}

function writeCustomDoctorsLocal(doctors: CustomDoctorRecord[]) {
  try {
    ensureCustomDoctorsLocal();
    fs.writeFileSync(CUSTOM_DOCTORS_FILE, JSON.stringify(doctors, null, 2), "utf-8");
  } catch (error) {
    console.error("Error writing local custom doctors file:", error);
  }
}

function readDeletedDoctorsLocal(): string[] {
  try {
    ensureDeletedDoctorsLocal();
    if (fs.existsSync(DELETED_DOCTORS_FILE)) {
      const data = fs.readFileSync(DELETED_DOCTORS_FILE, "utf-8");
      return JSON.parse(data);
    }
  } catch (error) {
    console.error("Error reading local deleted doctors file:", error);
  }
  return [];
}

function writeDeletedDoctorsLocal(list: string[]) {
  try {
    ensureDeletedDoctorsLocal();
    fs.writeFileSync(DELETED_DOCTORS_FILE, JSON.stringify(list, null, 2), "utf-8");
  } catch (error) {
    console.error("Error writing local deleted doctors file:", error);
  }
}

async function loadDeletedDoctorsKeys(): Promise<Set<string>> {
  const keysSet = new Set<string>();
  const localList = readDeletedDoctorsLocal();
  localList.forEach((k) => {
    if (!COLLATERAL_CONFLICT_BARE_IDS.has(k)) keysSet.add(k);
  });

  const supabase = getSupabase();
  if (supabase) {
    try {
      const data = await fetchAllRowsFromSupabase("deleted_doctors");
      if (data && data.length > 0) {
        const collateralToPurge: string[] = [];
        data.forEach((row: any) => {
          if (row.id) {
            if (COLLATERAL_CONFLICT_BARE_IDS.has(row.id)) {
              collateralToPurge.push(row.id);
            } else {
              keysSet.add(row.id);
            }
          }
        });
        if (collateralToPurge.length > 0) {
          console.log(`[Supabase] Purging ${collateralToPurge.length} collateral bare ID tombstones from deleted_doctors.`);
          await supabase.from("deleted_doctors").delete().in("id", collateralToPurge);
          await supabase.from("doctors").update({ is_active: true, updated_at: new Date().toISOString() }).in("id", collateralToPurge);
        }
        writeDeletedDoctorsLocal(Array.from(keysSet));
      }
    } catch (err: any) {
      console.error("[Supabase] loadDeletedDoctorsKeys failed:", err);
    }
  }
  updateCachedDeletedKeys(keysSet);
  return keysSet;
}

async function markDoctorAsDeleted(id: string, name?: string, araName?: string) {
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = name ? normalizeName(name) : "";
  const araKey = araName ? normalizeArabic(araName) : "";

  const keysToAdd = new Set<string>();
  if (nameKey) keysToAdd.add(nameKey);
  if (araKey) keysToAdd.add(araKey);
  if (idKey && nameKey) keysToAdd.add(`${idKey}_${nameKey}`);
  if (cleanId && nameKey) keysToAdd.add(`${cleanId}_${nameKey}`);
  if (idKey && araKey) keysToAdd.add(`${idKey}_${araKey}`);
  if (cleanId && araKey) keysToAdd.add(`${cleanId}_${araKey}`);

  // Only add bare ID tombstone if NO OTHER active doctor in the system has a different name
  const otherDoctorsShareId = NORMALIZED_DOCTORS_DATABASE.some(d => {
    const dIdKey = normalizeId(d.id);
    const dNameKey = normalizeName(d.name);
    return (dIdKey === idKey || d.id === cleanId) && nameKey && dNameKey !== nameKey;
  });

  if (!otherDoctorsShareId) {
    if (cleanId) keysToAdd.add(cleanId);
    if (idKey) keysToAdd.add(idKey);
  }

  const localList = readDeletedDoctorsLocal();
  const updatedSet = new Set([...localList, ...Array.from(keysToAdd)]);
  writeDeletedDoctorsLocal(Array.from(updatedSet));
  updateCachedDeletedKeys(updatedSet);

  const supabase = getSupabase();
  if (supabase) {
    try {
      const payload = Array.from(keysToAdd).map(k => ({ id: k, deleted_at: new Date().toISOString() }));
      const { error: delErr } = await supabase.from("deleted_doctors").upsert(payload, { onConflict: "id" });
      if (delErr) console.error("[Supabase] deleted_doctors upsert error:", delErr.message);

      if (cleanId && !otherDoctorsShareId) {
        const { error: docErr } = await supabase.from("doctors").update({ is_active: false, updated_at: new Date().toISOString() }).eq("id", cleanId);
        if (docErr) console.error("[Supabase] doctors deactivation error:", docErr.message);
      }
    } catch (err) {
      console.error("[Supabase] markDoctorAsDeleted failed:", err);
    }
  }
}

async function unmarkDoctorAsDeleted(id: string, name?: string, araName?: string) {
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = name ? normalizeName(name) : "";
  const araKey = araName ? normalizeArabic(araName) : "";

  const keysToRemove = new Set<string>();
  if (cleanId) keysToRemove.add(cleanId);
  if (idKey) keysToRemove.add(idKey);
  if (nameKey) keysToRemove.add(nameKey);
  if (araKey) keysToRemove.add(araKey);
  if (idKey && nameKey) keysToRemove.add(`${idKey}_${nameKey}`);
  if (cleanId && nameKey) keysToRemove.add(`${cleanId}_${nameKey}`);
  if (idKey && araKey) keysToRemove.add(`${idKey}_${araKey}`);
  if (cleanId && araKey) keysToRemove.add(`${cleanId}_${araKey}`);

  const localList = readDeletedDoctorsLocal();
  const updatedList = localList.filter((k) => !keysToRemove.has(k));
  writeDeletedDoctorsLocal(updatedList);
  updateCachedDeletedKeys(updatedList);

  const supabase = getSupabase();
  if (supabase) {
    try {
      const keysArray = Array.from(keysToRemove);
      if (keysArray.length > 0) {
        const { error: delErr } = await supabase.from("deleted_doctors").delete().in("id", keysArray);
        if (delErr) console.error("[Supabase] deleted_doctors delete error:", delErr.message);
      }
      if (cleanId) {
        const { error: docErr } = await supabase.from("doctors").update({ is_active: true, updated_at: new Date().toISOString() }).eq("id", cleanId);
        if (docErr) console.error("[Supabase] doctors reactivate error:", docErr.message);
      }
    } catch (err) {
      console.error("[Supabase] unmarkDoctorAsDeleted failed:", err);
    }
  }
}

async function loadCustomDoctors(deletedKeysArg?: Set<string>): Promise<CustomDoctorRecord[]> {
  const deletedKeys = deletedKeysArg || (await loadDeletedDoctorsKeys());
  const doctorsMap = new Map<string, CustomDoctorRecord>();
  const localList = readCustomDoctorsLocal();

  const isDoctorTombstoned = (id: string, name: string, araName?: string) => {
    const cleanId = (id || "").trim().replace(/^(emp\.|emp)/i, "");
    const idKey = normalizeId(cleanId);
    const nameKey = normalizeName(name);
    const araKey = araName ? normalizeArabic(araName) : "";
    if (idKey && deletedKeys.has(idKey)) return true;
    if (cleanId && deletedKeys.has(cleanId)) return true;
    if (nameKey && deletedKeys.has(nameKey)) return true;
    if (araKey && deletedKeys.has(araKey)) return true;
    if (idKey && nameKey && deletedKeys.has(`${idKey}_${nameKey}`)) return true;
    if (cleanId && nameKey && deletedKeys.has(`${cleanId}_${nameKey}`)) return true;
    if (idKey && araKey && deletedKeys.has(`${idKey}_${araKey}`)) return true;
    if (cleanId && araKey && deletedKeys.has(`${cleanId}_${araKey}`)) return true;
    return false;
  };

  localList.forEach((d) => {
    if (isDoctorTombstoned(d.id, d.name, d.arabicName) || (d.originalId && isDoctorTombstoned(d.originalId, d.name, d.arabicName))) {
      return;
    }
    const key = normalizeId(d.id) || normalizeName(d.name);
    if (key) doctorsMap.set(key, d);
  });

  const supabase = getSupabase();
  if (supabase) {
    try {
      const data = await fetchAllRowsFromSupabase("custom_doctors");
      if (data && data.length > 0) {
        const idsToDeleteFromSupabase: string[] = [];
        data.forEach((row: any) => {
          const docRec: CustomDoctorRecord = {
            id: row.id,
            name: row.name,
            arabicName: row.arabic_name || row.name,
            department: row.department || "General",
            mobileNumber: row.mobile_number || "",
            originalId: row.original_id || "",
            updatedAt: row.updated_at || new Date().toISOString(),
          };
          if (isDoctorTombstoned(docRec.id, docRec.name, docRec.arabicName) || (docRec.originalId && isDoctorTombstoned(docRec.originalId, docRec.name, docRec.arabicName))) {
            idsToDeleteFromSupabase.push(row.id);
            return;
          }
          const key = normalizeId(docRec.id) || normalizeName(docRec.name);
          if (key) doctorsMap.set(key, docRec);
        });
        if (idsToDeleteFromSupabase.length > 0) {
          await supabase.from("custom_doctors").delete().in("id", idsToDeleteFromSupabase);
        }
      }
    } catch (err: any) {
      console.error("[Supabase] loadCustomDoctors failed, using local fallback:", err);
    }
  }

  const validCustomDocs = Array.from(doctorsMap.values());
  writeCustomDoctorsLocal(validCustomDocs);
  return validCustomDocs;
}

async function saveCustomDoctorRecord(docRecord: CustomDoctorRecord): Promise<void> {
  const cleanId = docRecord.id.trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(docRecord.name);
  const origCleanId = docRecord.originalId ? docRecord.originalId.trim().replace(/^(emp\.|emp)/i, "") : "";
  const origKey = origCleanId ? normalizeId(origCleanId) : "";
  const origName = docRecord.originalName ? docRecord.originalName.trim() : "";
  const origNameKey = origName ? normalizeName(origName) : "";

  // 1. If this is an edit of an existing doctor and either ID or name changed, tombstone the old entry
  if (origCleanId && (origKey !== idKey || (origNameKey && origNameKey !== nameKey))) {
    await markDoctorAsDeleted(origCleanId, origName || undefined);
  }

  // 2. Unmark any previous deletion tombstones for this doctor or ID
  await unmarkDoctorAsDeleted(cleanId, docRecord.name);
  if (origCleanId && origKey === idKey) {
    await unmarkDoctorAsDeleted(origCleanId, docRecord.name);
  }

  // Ensure department is strictly a valid canonical specialty for database constraint safety
  const normDept = normalizeSpecialty(docRecord.department);
  let canonicalDepartment = normDept.department;
  if (!CANONICAL_SPECIALTIES.includes(canonicalDepartment as any)) {
    canonicalDepartment = "General Surgery";
  }

  const recordToSave: CustomDoctorRecord = {
    id: cleanId,
    name: docRecord.name.trim(),
    arabicName: docRecord.arabicName.trim() || docRecord.name.trim(),
    department: canonicalDepartment,
    mobileNumber: docRecord.mobileNumber ? docRecord.mobileNumber.trim() : "",
    originalId: origCleanId || "",
    originalName: origName || "",
    updatedAt: new Date().toISOString()
  };

  // 3. Update in-memory database targeting the exact record being edited
  let existingIndex = NORMALIZED_DOCTORS_DATABASE.findIndex(
    d => (origKey && normalizeId(d.id) === origKey && (!origNameKey || normalizeName(d.name) === origNameKey)) ||
         (origKey && normalizeId(d.id) === origKey) ||
         (idKey && normalizeId(d.id) === idKey && (!origNameKey || normalizeName(d.name) === nameKey)) ||
         (idKey && normalizeId(d.id) === idKey)
  );

  if (existingIndex !== -1) {
    NORMALIZED_DOCTORS_DATABASE[existingIndex] = {
      ...NORMALIZED_DOCTORS_DATABASE[existingIndex],
      id: cleanId,
      name: recordToSave.name,
      arabicName: recordToSave.arabicName,
      department: recordToSave.department,
      mobileNumber: recordToSave.mobileNumber
    };
  } else {
    NORMALIZED_DOCTORS_DATABASE.push({
      id: cleanId,
      name: recordToSave.name,
      arabicName: recordToSave.arabicName,
      department: recordToSave.department,
      mobileNumber: recordToSave.mobileNumber
    });
  }

  indexDoctorsList(NORMALIZED_DOCTORS_DATABASE);

  // Update lookup maps
  if (idKey) mobileNumbersByCodeMap.set(idKey, recordToSave.mobileNumber);
  if (nameKey) mobileNumbersByNameMap.set(nameKey, recordToSave.mobileNumber);
  if (origKey && origKey !== idKey) {
    mobileNumbersByCodeMap.delete(origKey);
  }
  if (origNameKey && origNameKey !== nameKey) {
    mobileNumbersByNameMap.delete(origNameKey);
  }

  // Also sync to custom_doctors_phones.json immediately
  const localPhones = readCustomPhonesLocal();
  if (recordToSave.mobileNumber) {
    localPhones[idKey] = recordToSave.mobileNumber;
    localPhones[cleanId] = recordToSave.mobileNumber;
  } else {
    delete localPhones[idKey];
    delete localPhones[cleanId];
  }
  if (origKey && origKey !== idKey) {
    delete localPhones[origKey];
    delete localPhones[origCleanId];
  }
  writeCustomPhonesLocal(localPhones);

  // 4. Update local custom doctors list
  const localList = readCustomDoctorsLocal();
  const existingLocalIdx = localList.findIndex(
    d => (origKey && normalizeId(d.id) === origKey && (!origNameKey || normalizeName(d.name) === origNameKey)) ||
         (origKey && normalizeId(d.id) === origKey) ||
         (idKey && normalizeId(d.id) === idKey)
  );

  if (existingLocalIdx !== -1) {
    localList[existingLocalIdx] = recordToSave;
  } else {
    localList.push(recordToSave);
  }
  writeCustomDoctorsLocal(localList);

  // 5. Atomic write to Supabase
  const supabase = getSupabase();
  if (supabase) {
    try {
      const operations: PromiseLike<any>[] = [];
      if (origCleanId && origKey !== idKey) {
        operations.push(supabase.from("custom_doctors").delete().eq("id", origCleanId));
        operations.push(supabase.from("doctors").update({ is_active: false, updated_at: new Date().toISOString() }).eq("id", origCleanId));
        operations.push(supabase.from("custom_doctor_phones").delete().eq("id", origCleanId));
      }

      // Upsert to custom_doctors
      operations.push(supabase.from("custom_doctors").upsert({
        id: recordToSave.id,
        name: recordToSave.name,
        arabic_name: recordToSave.arabicName,
        department: recordToSave.department,
        mobile_number: recordToSave.mobileNumber,
        original_id: recordToSave.originalId || "",
        updated_at: recordToSave.updatedAt || new Date().toISOString(),
      }, { onConflict: "id" }));

      // Upsert to doctors
      operations.push(supabase.from("doctors").upsert({
        id: recordToSave.id,
        name: recordToSave.name,
        arabic_name: recordToSave.arabicName,
        department: recordToSave.department,
        mobile_number: recordToSave.mobileNumber,
        is_active: true,
        updated_at: new Date().toISOString(),
      }, { onConflict: "id" }));

      // Upsert or delete custom_doctor_phones
      if (recordToSave.mobileNumber) {
        operations.push(supabase.from("custom_doctor_phones").upsert({
          id: cleanId,
          mobile_number: recordToSave.mobileNumber,
          updated_at: new Date().toISOString(),
        }, { onConflict: "id" }));
      } else {
        operations.push(supabase.from("custom_doctor_phones").delete().eq("id", cleanId));
      }

      // Cascade update checkins, monthly_checkins, and weekly_checkins
      const cascadePayload: Record<string, any> = {
        doctor_id: cleanId,
        doctor_name: recordToSave.name,
        doctor_arabic_name: recordToSave.arabicName,
        department: recordToSave.department,
        mobile_number: recordToSave.mobileNumber,
      };
      const orFilter = `doctor_id.eq.${cleanId}${origCleanId ? `,doctor_id.eq.${origCleanId}` : ""}`;

      operations.push(supabase.from("checkins").update(cascadePayload).or(orFilter));
      operations.push(supabase.from("monthly_checkins").update(cascadePayload).or(orFilter));
      operations.push(supabase.from("weekly_checkins").update(cascadePayload).or(orFilter));

      const results = await Promise.all(operations);
      for (const res of results) {
        if (res?.error) {
          console.error("[Supabase save error]:", res.error.message);
        }
      }
    } catch (err) {
      console.error("[Supabase] saveCustomDoctorRecord failed:", err);
    }
  }

  // 6. Cascade update in-memory daily, monthly, and archived check-ins
  const dailyCheckins = readCheckInsLocal();
  let dailyChanged = false;
  for (const c of dailyCheckins) {
    const idMatch = normalizeId(c.id) === idKey || (origKey && normalizeId(c.id) === origKey);
    const nameMatch = (nameKey && normalizeName(c.doctorName) === nameKey) || (origNameKey && normalizeName(c.doctorName) === origNameKey);
    if (idMatch || nameMatch) {
      c.id = cleanId;
      c.doctorName = recordToSave.name;
      c.doctorArabicName = recordToSave.arabicName;
      c.department = recordToSave.department;
      c.mobileNumber = recordToSave.mobileNumber;
      dailyChanged = true;
    }
  }
  if (dailyChanged) writeCheckInsLocal(dailyCheckins);

  const monthlyCheckins = readMonthlyCheckInsLocal();
  let monthlyChanged = false;
  for (const c of monthlyCheckins) {
    const idMatch = normalizeId(c.id) === idKey || (origKey && normalizeId(c.id) === origKey);
    const nameMatch = (nameKey && normalizeName(c.doctorName) === nameKey) || (origNameKey && normalizeName(c.doctorName) === origNameKey);
    if (idMatch || nameMatch) {
      c.id = cleanId;
      c.doctorName = recordToSave.name;
      c.doctorArabicName = recordToSave.arabicName;
      c.department = recordToSave.department;
      c.mobileNumber = recordToSave.mobileNumber;
      monthlyChanged = true;
    }
  }
  if (monthlyChanged) writeMonthlyCheckInsLocal(monthlyCheckins);

  try {
    const archivePath = path.join(DATA_DIR, "historical_checkins_archive.json");
    if (fs.existsSync(archivePath)) {
      const archiveList: CheckIn[] = JSON.parse(fs.readFileSync(archivePath, "utf-8")) || [];
      let archiveChanged = false;
      for (const c of archiveList) {
        const idMatch = normalizeId(c.id) === idKey || (origKey && normalizeId(c.id) === origKey);
        const nameMatch = (nameKey && normalizeName(c.doctorName) === nameKey) || (origNameKey && normalizeName(c.doctorName) === origNameKey);
        if (idMatch || nameMatch) {
          c.id = cleanId;
          c.doctorName = recordToSave.name;
          c.doctorArabicName = recordToSave.arabicName;
          c.department = recordToSave.department;
          c.mobileNumber = recordToSave.mobileNumber;
          archiveChanged = true;
        }
      }
      if (archiveChanged) {
        fs.writeFileSync(archivePath, JSON.stringify(archiveList, null, 2), "utf-8");
      }
    }
  } catch (e) {
    console.warn("Failed to cascade doctor update to historical archive:", e);
  }

  invalidateCheckinsCache();
  invalidateMonthlyCache();
  lastDoctorsRefreshTime = 0;
  doctorsRefreshPromise = null;
}

async function deleteCustomDoctorRecord(id: string, name?: string): Promise<void> {
  const cleanId = (id || "").trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const inputNameKey = name ? normalizeName(name) : normalizeName(cleanId);

  // Robust doctor resolution: search in-memory database AND local custom doctors
  let targetId = cleanId;
  let targetName = name;
  let targetArabicName: string | undefined;

  const localCustom = readCustomDoctorsLocal();
  const existingDoc = NORMALIZED_DOCTORS_DATABASE.find(d => 
    normalizeId(d.id) === idKey || d.id === cleanId || 
    (name && normalizeName(d.name) === normalizeName(name)) ||
    normalizeName(d.name) === idKey || normalizeName(d.name) === inputNameKey ||
    (d.arabicName && normalizeArabic(d.arabicName) === inputNameKey)
  ) || localCustom.find(d => 
    normalizeId(d.id) === idKey || d.id === cleanId ||
    (name && normalizeName(d.name) === normalizeName(name)) ||
    normalizeName(d.name) === idKey || normalizeName(d.name) === inputNameKey ||
    (d.arabicName && normalizeArabic(d.arabicName) === inputNameKey)
  );

  if (existingDoc) {
    targetId = existingDoc.id ? String(existingDoc.id).trim().replace(/^(emp\.|emp)/i, "") : cleanId;
    targetName = targetName || existingDoc.name;
    targetArabicName = existingDoc.arabicName;
  }

  const effectiveId = targetId || cleanId;
  const effectiveIdKey = normalizeId(effectiveId);
  const nameKey = targetName ? normalizeName(targetName) : "";
  const araKey = targetArabicName ? normalizeArabic(targetArabicName) : "";

  // Check if other active doctors share this ID (duplicate conflict case)
  const otherDoctorsShareId = NORMALIZED_DOCTORS_DATABASE.some(d => {
    const dIdKey = normalizeId(d.id);
    const dNameKey = normalizeName(d.name);
    return (dIdKey === effectiveIdKey || d.id === effectiveId) && nameKey && dNameKey !== nameKey;
  });

  // 1. Mark as deleted in tombstones (both locally and Supabase)
  await markDoctorAsDeleted(effectiveId, targetName, targetArabicName);
  if (cleanId && cleanId !== effectiveId) {
    await markDoctorAsDeleted(cleanId, targetName, targetArabicName);
  }

  // 2. Remove from in-memory NORMALIZED_DOCTORS_DATABASE targeting this specific doctor
  NORMALIZED_DOCTORS_DATABASE = NORMALIZED_DOCTORS_DATABASE.filter(d => {
    const dIdKey = normalizeId(d.id);
    const dNameKey = normalizeName(d.name);
    const dAraKey = d.arabicName ? normalizeArabic(d.arabicName) : "";

    if (nameKey && (dIdKey === effectiveIdKey || d.id === effectiveId || dIdKey === idKey || d.id === cleanId)) {
      if (dNameKey === nameKey || (araKey && dAraKey === araKey)) return false;
      if (!otherDoctorsShareId) return false;
    }
    if (!otherDoctorsShareId && (dIdKey === effectiveIdKey || d.id === effectiveId || dIdKey === idKey || d.id === cleanId)) {
      return false;
    }
    if (nameKey && dNameKey === nameKey && (!d.id || dIdKey === effectiveIdKey || d.id === effectiveId || !otherDoctorsShareId)) {
      return false;
    }
    return true;
  });

  // 3. Clean up custom_doctors.json
  const currentCustom = readCustomDoctorsLocal();
  const updatedCustom = currentCustom.filter(d => {
    const dIdKey = normalizeId(d.id);
    const dOrigKey = normalizeId(d.originalId || "");
    const dNameKey = normalizeName(d.name);
    const dAraKey = d.arabicName ? normalizeArabic(d.arabicName) : "";

    const matchesId = dIdKey === effectiveIdKey || dIdKey === idKey || dOrigKey === effectiveIdKey || dOrigKey === idKey || d.id === effectiveId || d.id === cleanId;
    const matchesName = nameKey && dNameKey === nameKey;
    const matchesAra = araKey && dAraKey === araKey;

    if (matchesId && (matchesName || matchesAra || !otherDoctorsShareId)) return false;
    if (matchesName && (!otherDoctorsShareId || matchesId)) return false;
    if (matchesAra && (!otherDoctorsShareId || matchesId)) return false;
    return true;
  });
  writeCustomDoctorsLocal(updatedCustom);

  // 4. Clean up custom_doctors_phones.json and phone maps only if no other doctor shares this ID
  if (effectiveIdKey && !otherDoctorsShareId) {
    mobileNumbersByCodeMap.delete(effectiveIdKey);
    if (idKey) mobileNumbersByCodeMap.delete(idKey);
    const localPhones = readCustomPhonesLocal();
    if (localPhones[effectiveIdKey] || localPhones[effectiveId] || localPhones[idKey] || localPhones[cleanId]) {
      delete localPhones[effectiveIdKey];
      delete localPhones[effectiveId];
      delete localPhones[idKey];
      delete localPhones[cleanId];
      writeCustomPhonesLocal(localPhones);
    }
  }

  // 5. Atomic write to Supabase
  const supabase = getSupabase();
  if (supabase) {
    try {
      const tombstones: { id: string; deleted_at: string }[] = [];
      const keys = new Set<string>();
      if (!otherDoctorsShareId) {
        if (effectiveId) keys.add(effectiveId);
        if (effectiveIdKey) keys.add(effectiveIdKey);
        if (cleanId) keys.add(cleanId);
        if (idKey) keys.add(idKey);
      }
      if (nameKey) keys.add(nameKey);
      if (araKey) keys.add(araKey);
      if (effectiveIdKey && nameKey) keys.add(`${effectiveIdKey}_${nameKey}`);
      if (effectiveId && nameKey) keys.add(`${effectiveId}_${nameKey}`);
      if (effectiveIdKey && araKey) keys.add(`${effectiveIdKey}_${araKey}`);
      if (idKey && nameKey) keys.add(`${idKey}_${nameKey}`);
      if (cleanId && nameKey) keys.add(`${cleanId}_${nameKey}`);

      for (const k of keys) {
        tombstones.push({ id: k, deleted_at: new Date().toISOString() });
      }

      const promises: any[] = [];
      if (tombstones.length > 0) {
        promises.push(supabase.from("deleted_doctors").upsert(tombstones, { onConflict: "id" }));
      }
      if (!otherDoctorsShareId) {
        promises.push(
          supabase.from("doctors").update({ is_active: false, updated_at: new Date().toISOString() })
            .or(`id.eq.${effectiveId},id.eq.${cleanId}` + (targetName ? `,name.eq.${targetName}` : ""))
        );
        promises.push(
          supabase.from("custom_doctors").delete()
            .or(`id.eq.${effectiveId},id.eq.${cleanId},original_id.eq.${effectiveId},original_id.eq.${cleanId}` + (targetName ? `,name.eq.${targetName}` : ""))
        );
        promises.push(
          supabase.from("custom_doctor_phones").delete().in("id", [effectiveId, effectiveIdKey, cleanId, idKey].filter(Boolean))
        );
      } else {
        if (targetName) {
          promises.push(supabase.from("custom_doctors").delete().match({ id: effectiveId, name: targetName }));
        } else {
          promises.push(supabase.from("custom_doctors").delete().eq("id", effectiveId));
        }
      }

      if (targetName) {
        promises.push(supabase.from("checkins").delete().match({ doctor_id: effectiveId, doctor_name: targetName }));
      } else {
        promises.push(supabase.from("checkins").delete().or(`doctor_id.eq.${effectiveId},doctor_id.eq.${cleanId}`));
      }

      const results = await Promise.all(promises);
      for (const res of results) {
        if (res?.error) {
          console.error(`[Supabase delete error]:`, res.error.message);
        }
      }
    } catch (err: any) {
      console.error("[Supabase] deleteCustomDoctorRecord failed:", err.message);
    }
  }

  // 6. Remove from daily check-ins targeting this specific doctor
  const dailyCheckins = readCheckInsLocal();
  const filteredDaily = dailyCheckins.filter(c => {
    const cIdKey = normalizeId(c.id);
    const cNameKey = normalizeName(c.doctorName);
    if (nameKey) {
      return !((cIdKey === effectiveIdKey || c.id === effectiveId || cIdKey === idKey || c.id === cleanId) && cNameKey === nameKey);
    }
    return cIdKey !== effectiveIdKey && c.id !== effectiveId && cIdKey !== idKey && c.id !== cleanId;
  });
  if (filteredDaily.length !== dailyCheckins.length) {
    writeCheckInsLocal(filteredDaily);
  }

  // 7. Re-index in memory immediately
  updateCachedDeletedKeys(readDeletedDoctorsLocal());
  indexDoctorsList(NORMALIZED_DOCTORS_DATABASE);
  lastDoctorsRefreshTime = 0;
  doctorsRefreshPromise = null;
}

// High-performance batch deletion: executes batch Supabase operations, updates memory and disk once
async function deleteCustomDoctorsBatch(items: Array<{ id: string; name?: string } | string>): Promise<number> {
  if (!items || items.length === 0) return 0;

  const parsedItems: { cleanId: string; idKey: string; nameKey: string; araKey: string; name?: string }[] = [];
  const keysToAdd: string[] = [];
  const cleanIdsToDeactivate: string[] = [];
  const localCustom = readCustomDoctorsLocal();

  for (const item of items) {
    const rawId = typeof item === "object" && item !== null ? item.id : String(item);
    let rawName = typeof item === "object" && item !== null ? item.name : undefined;
    let cleanId = rawId.trim().replace(/^(emp\.|emp)/i, "");
    let idKey = normalizeId(cleanId);
    const inputNameKey = rawName ? normalizeName(rawName) : normalizeName(cleanId);

    let rawAraName: string | undefined;

    const existing = NORMALIZED_DOCTORS_DATABASE.find(d => 
      normalizeId(d.id) === idKey || d.id === cleanId ||
      (rawName && normalizeName(d.name) === normalizeName(rawName)) ||
      normalizeName(d.name) === idKey || normalizeName(d.name) === inputNameKey ||
      (d.arabicName && normalizeArabic(d.arabicName) === inputNameKey)
    ) || localCustom.find(d => 
      normalizeId(d.id) === idKey || d.id === cleanId ||
      (rawName && normalizeName(d.name) === normalizeName(rawName)) ||
      normalizeName(d.name) === idKey || normalizeName(d.name) === inputNameKey ||
      (d.arabicName && normalizeArabic(d.arabicName) === inputNameKey)
    );

    if (existing) {
      cleanId = existing.id ? String(existing.id).trim().replace(/^(emp\.|emp)/i, "") : cleanId;
      idKey = normalizeId(cleanId);
      rawName = rawName || existing.name;
      rawAraName = existing.arabicName;
    }

    const nameKey = rawName ? normalizeName(rawName) : "";
    const araKey = rawAraName ? normalizeArabic(rawAraName) : "";

    const otherDoctorsShareId = NORMALIZED_DOCTORS_DATABASE.some(d => {
      const dIdKey = normalizeId(d.id);
      const dNameKey = normalizeName(d.name);
      return (dIdKey === idKey || d.id === cleanId) && nameKey && dNameKey !== nameKey;
    });

    if (!otherDoctorsShareId) {
      if (cleanId) {
        keysToAdd.push(cleanId);
        cleanIdsToDeactivate.push(cleanId);
      }
      if (idKey && idKey !== cleanId) keysToAdd.push(idKey);
    }

    if (idKey && nameKey) keysToAdd.push(`${idKey}_${nameKey}`);
    if (cleanId && nameKey && `${cleanId}_${nameKey}` !== `${idKey}_${nameKey}`) keysToAdd.push(`${cleanId}_${nameKey}`);
    if (nameKey) keysToAdd.push(nameKey);
    if (araKey) keysToAdd.push(araKey);
    if (idKey && araKey) keysToAdd.push(`${idKey}_${araKey}`);
    if (cleanId && araKey && `${cleanId}_${araKey}` !== `${idKey}_${araKey}`) keysToAdd.push(`${cleanId}_${araKey}`);

    parsedItems.push({ cleanId, idKey, nameKey, araKey, name: rawName });
  }

  // 1. Update local deleted list
  const localDeleted = readDeletedDoctorsLocal();
  const updatedDeletedSet = new Set([...localDeleted, ...keysToAdd]);
  writeDeletedDoctorsLocal(Array.from(updatedDeletedSet));
  updateCachedDeletedKeys(updatedDeletedSet);

  // 2. Filter local custom doctors targeting specific records
  const updatedCustom = localCustom.filter(d => {
    const dIdKey = normalizeId(d.id);
    const dOrigKey = normalizeId(d.originalId || "");
    const dNameKey = normalizeName(d.name);
    const dAraKey = d.arabicName ? normalizeArabic(d.arabicName) : "";

    for (const p of parsedItems) {
      const matchesId = dIdKey === p.idKey || dOrigKey === p.idKey || d.id === p.cleanId;
      const matchesName = p.nameKey && dNameKey === p.nameKey;
      const matchesAra = p.araKey && dAraKey === p.araKey;

      if (matchesId && (matchesName || matchesAra || !p.nameKey)) return false;
      if (matchesName && matchesId) return false;
      if (matchesAra && matchesId) return false;
    }
    return true;
  });
  writeCustomDoctorsLocal(updatedCustom);

  // 3. Filter phones for non-shared IDs
  const localPhones = readCustomPhonesLocal();
  let phonesChanged = false;
  for (const p of parsedItems) {
    const isShared = NORMALIZED_DOCTORS_DATABASE.some(d => {
      const dIdKey = normalizeId(d.id);
      const dNameKey = normalizeName(d.name);
      return (dIdKey === p.idKey || d.id === p.cleanId) && p.nameKey && dNameKey !== p.nameKey;
    });
    if (!isShared) {
      mobileNumbersByCodeMap.delete(p.idKey);
      if (localPhones[p.idKey]) { delete localPhones[p.idKey]; phonesChanged = true; }
      if (localPhones[p.cleanId]) { delete localPhones[p.cleanId]; phonesChanged = true; }
    }
  }
  if (phonesChanged) writeCustomPhonesLocal(localPhones);

  // 4. Filter in-memory database targeting specific records
  NORMALIZED_DOCTORS_DATABASE = NORMALIZED_DOCTORS_DATABASE.filter(d => {
    const dIdKey = normalizeId(d.id);
    const dNameKey = normalizeName(d.name);
    const dAraKey = d.arabicName ? normalizeArabic(d.arabicName) : "";

    for (const p of parsedItems) {
      const matchesId = dIdKey === p.idKey || d.id === p.cleanId;
      const matchesName = p.nameKey && dNameKey === p.nameKey;
      const matchesAra = p.araKey && dAraKey === p.araKey;

      if (matchesId && (matchesName || matchesAra || !p.nameKey)) return false;
      if (matchesName && matchesId) return false;
      if (matchesAra && matchesId) return false;
    }
    return true;
  });

  // 5. Batch update Supabase
  const supabase = getSupabase();
  if (supabase) {
    try {
      const deletedEntries = keysToAdd.map(k => ({ id: k, deleted_at: new Date().toISOString() }));
      const promises: any[] = [];
      if (deletedEntries.length > 0) {
        promises.push(supabase.from("deleted_doctors").upsert(deletedEntries, { onConflict: "id" }));
      }
      if (cleanIdsToDeactivate.length > 0) {
        promises.push(supabase.from("doctors").update({ is_active: false, updated_at: new Date().toISOString() }).in("id", cleanIdsToDeactivate));
        promises.push(supabase.from("custom_doctor_phones").delete().in("id", cleanIdsToDeactivate));
      }
      for (const p of parsedItems) {
        if (p.name) {
          promises.push(supabase.from("custom_doctors").delete().match({ id: p.cleanId, name: p.name }));
        } else {
          promises.push(supabase.from("custom_doctors").delete().eq("id", p.cleanId));
        }
      }
      await Promise.all(promises);
    } catch (err: any) {
      console.error("[Supabase] deleteCustomDoctorsBatch failed:", err.message);
    }
  }

  // 6. Filter daily checkins
  const dailyCheckins = readCheckInsLocal();
  const filteredDaily = dailyCheckins.filter(c => {
    const cIdKey = normalizeId(c.id);
    const cNameKey = normalizeName(c.doctorName);
    for (const p of parsedItems) {
      if (p.nameKey) {
        if ((cIdKey === p.idKey || c.id === p.cleanId) && cNameKey === p.nameKey) return false;
      } else {
        if (cIdKey === p.idKey || c.id === p.cleanId) return false;
      }
    }
    return true;
  });
  if (filteredDaily.length !== dailyCheckins.length) {
    writeCheckInsLocal(filteredDaily);
  }

  // 7. Re-index in memory once!
  updateCachedDeletedKeys(readDeletedDoctorsLocal());
  indexDoctorsList(NORMALIZED_DOCTORS_DATABASE);
  lastDoctorsRefreshTime = 0;
  doctorsRefreshPromise = null;

  return parsedItems.length;
}

// Monthly Check-Ins (30-Day Rolling Attendance Roster) and backward-compatible weekly helpers
const MONTHLY_CHECKINS_FILE = path.join(DATA_DIR, "monthly_checkins.json");
const WEEKLY_CHECKINS_FILE = path.join(DATA_DIR, "weekly_checkins.json");

function ensureLocalMonthlyData() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(MONTHLY_CHECKINS_FILE)) {
    if (fs.existsSync(WEEKLY_CHECKINS_FILE)) {
      try {
        const raw = fs.readFileSync(WEEKLY_CHECKINS_FILE, "utf-8");
        const parsed: CheckIn[] = JSON.parse(raw);
        // Prune initial migration to 30 days immediately if needed
        const distinctDates = Array.from(new Set(parsed.map(c => getEgyptDateStr(c.timestamp)))).sort();
        let initialData = parsed;
        if (distinctDates.length > 30) {
          const keepDates = new Set(distinctDates.slice(distinctDates.length - 30));
          initialData = parsed.filter(c => keepDates.has(getEgyptDateStr(c.timestamp)));
        }
        fs.writeFileSync(MONTHLY_CHECKINS_FILE, JSON.stringify(initialData, null, 2), "utf-8");
      } catch (e) {
        fs.writeFileSync(MONTHLY_CHECKINS_FILE, JSON.stringify([], null, 2), "utf-8");
      }
    } else {
      fs.writeFileSync(MONTHLY_CHECKINS_FILE, JSON.stringify([], null, 2), "utf-8");
    }
  }
  if (!fs.existsSync(WEEKLY_CHECKINS_FILE)) {
    fs.writeFileSync(WEEKLY_CHECKINS_FILE, JSON.stringify([], null, 2), "utf-8");
  }
}

function ensureLocalWeeklyData() {
  ensureLocalMonthlyData();
}

function readMonthlyCheckInsLocal(): CheckIn[] {
  try {
    ensureLocalMonthlyData();
    if (fs.existsSync(MONTHLY_CHECKINS_FILE)) {
      const data = fs.readFileSync(MONTHLY_CHECKINS_FILE, "utf-8");
      return JSON.parse(data);
    }
  } catch (error) {
    console.error("Error reading local monthly checkins file:", error);
  }
  return [];
}

function writeMonthlyCheckInsLocal(checkins: CheckIn[]) {
  try {
    ensureLocalMonthlyData();
    fs.writeFileSync(MONTHLY_CHECKINS_FILE, JSON.stringify(checkins, null, 2), "utf-8");
    // Keep weekly_checkins.json synchronized for backward compatibility
    fs.writeFileSync(WEEKLY_CHECKINS_FILE, JSON.stringify(checkins, null, 2), "utf-8");
  } catch (error) {
    console.error("Error writing local monthly checkins file:", error);
  }
}

const readWeeklyCheckInsLocal = readMonthlyCheckInsLocal;
const writeWeeklyCheckInsLocal = writeMonthlyCheckInsLocal;

// 30-Day FIFO Sliding Window: strictly enforces maximum 30 distinct past/active calendar days.
// Future scheduled dates (from Weekly Roster Planner) are ALWAYS preserved and never evict past history.
async function pruneMonthlyCheckInsTo30Days(checkins: CheckIn[]): Promise<CheckIn[]> {
  const activeTodayDate = getEgyptDateInfo().isoDate;
  const dateMap = new Map<string, CheckIn[]>();
  for (const c of checkins) {
    const d = getEgyptDateStr(c.timestamp);
    if (!dateMap.has(d)) dateMap.set(d, []);
    dateMap.get(d)!.push(c);
  }

  const pastOrTodayDates = Array.from(dateMap.keys())
    .filter((d) => d <= activeTodayDate)
    .sort();
  const futureDates = Array.from(dateMap.keys()).filter((d) => d > activeTodayDate);

  if (pastOrTodayDates.length <= 30) {
    return checkins;
  }

  const excessCount = pastOrTodayDates.length - 30;
  const datesToDelete = pastOrTodayDates.slice(0, excessCount);
  const datesToKeep = new Set([...pastOrTodayDates.slice(excessCount), ...futureDates]);

  console.log(`[Elite Server] 30-Day Rolling Window: Archiving ${datesToDelete.length} oldest dates (${datesToDelete.join(", ")}). Preserving in Supabase, archive file & ${futureDates.length} upcoming scheduled date(s).`);

  // 1. Safely archive older records locally so no data is ever lost
  try {
    const archivePath = path.join(DATA_DIR, "historical_checkins_archive.json");
    let existingArchive: CheckIn[] = [];
    if (fs.existsSync(archivePath)) {
      try {
        existingArchive = JSON.parse(fs.readFileSync(archivePath, "utf-8")) || [];
      } catch (_) {}
    }
    const archivedItems = checkins.filter(c => !datesToKeep.has(getEgyptDateStr(c.timestamp)));
    const archiveMap = new Map<string, CheckIn>();
    for (const item of existingArchive) {
      archiveMap.set(`${item.id}_${getEgyptDateStr(item.timestamp)}`, item);
    }
    for (const item of archivedItems) {
      archiveMap.set(`${item.id}_${getEgyptDateStr(item.timestamp)}`, item);
    }
    fs.writeFileSync(archivePath, JSON.stringify(Array.from(archiveMap.values()), null, 2), "utf-8");
  } catch (archiveErr) {
    console.error("[Elite Server] Failed to archive older check-ins to disk:", archiveErr);
  }

  // 2. Retain only the active 30 days for the rolling monthly view in local active file
  // Note: We deliberately do NOT delete from Supabase so historical reports remain available
  const pruned = checkins.filter(c => datesToKeep.has(getEgyptDateStr(c.timestamp)));
  return pruned;
}

let monthlyCheckinsCache: CheckIn[] | null = null;
let lastMonthlyFetchTime = 0;
const MONTHLY_CACHE_TTL = 30000; // 30 seconds cache

function invalidateMonthlyCache() {
  monthlyCheckinsCache = null;
  lastMonthlyFetchTime = 0;
}
const invalidateWeeklyCache = invalidateMonthlyCache;

// Fetch all monthly checkins (30-day rolling window, cloud/local)
async function readMonthlyCheckIns(): Promise<CheckIn[]> {
  const now = Date.now();
  if (monthlyCheckinsCache && (now - lastMonthlyFetchTime < MONTHLY_CACHE_TTL)) {
    return monthlyCheckinsCache;
  }

  let list: CheckIn[] = [];
  const supabase = getSupabase();
  if (supabase) {
    try {
      let data = await fetchAllRowsFromSupabase(
        "monthly_checkins",
        (q) => q.order("checkin_timestamp", { ascending: false }),
        CHECKIN_SLIM_COLUMNS
      );

      // If monthly_checkins table is empty, check legacy weekly_checkins table
      if (!Array.isArray(data) || data.length === 0) {
        const weeklyData = await fetchAllRowsFromSupabase(
          "weekly_checkins",
          (q) => q.order("checkin_timestamp", { ascending: false }),
          CHECKIN_SLIM_COLUMNS
        );
        if (Array.isArray(weeklyData) && weeklyData.length > 0) {
          data = weeklyData;
        }
      }
      
      if (Array.isArray(data) && data.length > 0) {
        list = data.map((row: any) => ({
          id: row.doctor_id,
          doctorName: row.doctor_name,
          doctorArabicName: row.doctor_arabic_name || row.doctor_name,
          department: row.department,
          shifts: Array.isArray(row.shifts) ? row.shifts : [],
          timestamp: row.checkin_timestamp,
          mobileNumber: row.mobile_number || "",
        }));
      } else {
        list = readMonthlyCheckInsLocal();
      }
    } catch (err: any) {
      console.error("[Supabase] readMonthlyCheckIns failed, falling back to local:", err);
      list = readMonthlyCheckInsLocal();
    }
  } else {
    list = readMonthlyCheckInsLocal();
  }

  // Enforce 30-day FIFO sliding window
  list = await pruneMonthlyCheckInsTo30Days(list);
  if (!process.env.VERCEL) {
    writeMonthlyCheckInsLocal(list);
  }
  ensureBaseDoctorsInitialized();

  // Normalize details
  const result = list
    .map(c => {
      let id = c.id.replace(/^(emp\.|emp)/i, "");
      const cleanIdKey = normalizeId(id);
      const nameKey = normalizeName(c.doctorName);
      const masterDoc = DOCTORS_BY_ID_MAP.get(cleanIdKey) || DOCTORS_BY_NAME_MAP.get(nameKey);
      let dept = masterDoc?.department || c.department;
      
      if (NEPHROLOGY_DOCTOR_IDS.has(id)) {
        dept = "Nephrology";
      } else if (c.doctorName === "Amr Mohamed Sabry" || id === "201") {
        id = "201";
        dept = "Physical Medicine";
      } else if (c.doctorName === "Beshoy Nagy Farag Gerges" || id === "2310") {
        dept = "Physical Medicine";
      } else if (c.doctorName === "Omar Ahmed Osama Ebrahim" || id === "2120") {
        dept = "Internal Medicine";
      } else if (c.doctorName === "Abdelrahman Mahmoud Bassyoni Mohamed" || id === "2956") {
        dept = "Radiology";
      } else if (id === "347" || (c.doctorName && c.doctorName.toLowerCase().includes("kareem mohamed abdelkader"))) {
        dept = "Radiology";
      } else if (c.doctorName === "Moustafa Mohamed Mahmoud AbdelMagid" || id === "3365") {
        dept = "Pediatrics";
      } else if (c.doctorName === "Amany Mansour Elsayed Mohamed" || id === "724") {
        dept = "Nephrology";
      }

      const mobileNumber = c.mobileNumber || mobileNumbersByCodeMap.get(cleanIdKey) || mobileNumbersByNameMap.get(nameKey) || "";

      return {
        ...c,
        id,
        department: normalizeDepartment(dept),
        mobileNumber
      };
    })
    .filter(c => c.id.toLowerCase().trim() !== "emp");

  monthlyCheckinsCache = result;
  lastMonthlyFetchTime = Date.now();
  return result;
}

const readWeeklyCheckIns = readMonthlyCheckIns;

// Add or update check-in (atomic upsert or clean replace)
async function addCheckIn(checkin: CheckIn): Promise<void> {
  invalidateCheckinsCache();
  const cleanId = checkin.id.trim().replace(/^(emp\.|emp)/i, "");
  const normalizedCheckIn: CheckIn = {
    ...checkin,
    id: cleanId,
  };

  const supabase = getSupabase();
  if (supabase) {
    try {
      const payload = {
        doctor_id: cleanId,
        doctor_name: checkin.doctorName,
        doctor_arabic_name: checkin.doctorArabicName || checkin.doctorName,
        department: checkin.department,
        shifts: checkin.shifts,
        mobile_number: checkin.mobileNumber || "",
        checkin_timestamp: checkin.timestamp,
        checkin_date: getEgyptDateStr(checkin.timestamp),
      };

      // Try atomic upsert first
      const { error: upsertErr } = await supabase
        .from("checkins")
        .upsert(payload, { onConflict: "doctor_id" });

      if (upsertErr) {
        // Fallback for schemas without unique constraint
        await supabase.from("checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${checkin.id}`);
        await supabase.from("checkins").insert(payload);
      }
    } catch (err) {
      console.error("[Supabase] addCheckIn failed:", err);
    }
  }

  const list = readCheckInsLocal();
  const filtered = list.filter(c => normalizeId(c.id) !== normalizeId(cleanId));
  filtered.push(normalizedCheckIn);
  writeCheckInsLocal(filtered);
}

// Add or update monthly check-in (cumulative 30-day roster, one row per doctor per day)
async function addMonthlyCheckIn(checkin: CheckIn): Promise<void> {
  invalidateMonthlyCache();
  const cleanId = checkin.id.trim().replace(/^(emp\.|emp)/i, "");
  const dateStr = getEgyptDateStr(checkin.timestamp);
  const normalizedCheckIn: CheckIn = {
    ...checkin,
    id: cleanId,
  };

  const supabase = getSupabase();
  if (supabase) {
    try {
      const payload = {
        doctor_id: cleanId,
        doctor_name: checkin.doctorName,
        doctor_arabic_name: checkin.doctorArabicName || checkin.doctorName,
        department: checkin.department,
        shifts: checkin.shifts,
        mobile_number: checkin.mobileNumber || "",
        checkin_timestamp: checkin.timestamp,
        checkin_date: dateStr,
      };

      // Atomic upsert to monthly_checkins
      const { error: upsertErr } = await supabase
        .from("monthly_checkins")
        .upsert(payload, { onConflict: "doctor_id,checkin_date" });

      if (upsertErr) {
        await supabase.from("monthly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_date", dateStr);
        await supabase.from("monthly_checkins").insert(payload);
      }

      // Also upsert to legacy weekly_checkins for backward compatibility
      try {
        await supabase.from("weekly_checkins").upsert(payload, { onConflict: "doctor_id,checkin_date" });
      } catch {}
    } catch (err) {
      console.error("[Supabase] addMonthlyCheckIn failed:", err);
    }
  }

  const list = readMonthlyCheckInsLocal();
  const filtered = list.filter(c => {
    const cDate = getEgyptDateStr(c.timestamp);
    return !(normalizeId(c.id) === normalizeId(cleanId) && cDate === dateStr);
  });
  filtered.push(normalizedCheckIn);

  // Enforce 30-day FIFO sliding window on additions
  const pruned = await pruneMonthlyCheckInsTo30Days(filtered);
  writeMonthlyCheckInsLocal(pruned);
}

const addWeeklyCheckIn = addMonthlyCheckIn;

// Delete a single daily check-in
async function deleteCheckIn(id: string): Promise<boolean> {
  invalidateCheckinsCache();
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idNorm = normalizeId(cleanId);

  const supabase = getSupabase();
  if (supabase) {
    try {
      await supabase.from("checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`);
    } catch (err) {
      console.error("[Supabase] deleteCheckIn failed:", err);
    }
  }

  const list = readCheckInsLocal();
  const filtered = list.filter(c => normalizeId(c.id) !== idNorm);
  if (filtered.length === list.length) {
    return false;
  }
  writeCheckInsLocal(filtered);
  return true;
}

// Delete a monthly/weekly check-in matching doctor ID AND target date
async function deleteMonthlyCheckIn(id: string, timestamp: string): Promise<void> {
  invalidateMonthlyCache();
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idNorm = normalizeId(cleanId);
  const dateStr = getEgyptDateStr(timestamp);

  const supabase = getSupabase();
  if (supabase) {
    try {
      await Promise.all([
        supabase.from("monthly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_date", dateStr),
        supabase.from("weekly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_date", dateStr),
      ]);
    } catch (err) {
      console.error("[Supabase] deleteMonthlyCheckIn failed:", err);
    }
  }

  const list = readMonthlyCheckInsLocal();
  const filtered = list.filter(c => {
    const cDate = getEgyptDateStr(c.timestamp);
    return !(normalizeId(c.id) === idNorm && cDate === dateStr);
  });
  writeMonthlyCheckInsLocal(filtered);
}

const deleteWeeklyCheckIn = deleteMonthlyCheckIn;

// Clear all daily check-ins
async function clearAllCheckIns(): Promise<void> {
  invalidateCheckinsCache();
  const supabase = getSupabase();
  if (supabase) {
    try {
      await supabase.from("checkins").delete().neq("doctor_id", "__none__");
    } catch (err) {
      console.error("[Supabase] clearAllCheckIns failed:", err);
    }
  }

  writeCheckInsLocal([]);
}

// Clear all monthly check-ins (and legacy weekly check-ins)
async function clearMonthlyCheckIns(): Promise<void> {
  invalidateMonthlyCache();
  const supabase = getSupabase();
  if (supabase) {
    try {
      await Promise.all([
        supabase.from("monthly_checkins").delete().neq("doctor_id", "__none__"),
        supabase.from("weekly_checkins").delete().neq("doctor_id", "__none__"),
      ]);
    } catch (err) {
      console.error("[Supabase] clearMonthlyCheckIns failed:", err);
    }
  }

  writeMonthlyCheckInsLocal([]);
}

const clearWeeklyCheckIns = clearMonthlyCheckIns;

const HISTORICAL_ARCHIVE_FILE = path.join(DATA_DIR, "historical_checkins_archive.json");

function readHistoricalArchiveLocal(): CheckIn[] {
  try {
    if (fs.existsSync(HISTORICAL_ARCHIVE_FILE)) {
      const raw = fs.readFileSync(HISTORICAL_ARCHIVE_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.warn("Error reading historical_checkins_archive.json:", err);
  }
  return [];
}

function writeHistoricalArchiveLocal(checkins: CheckIn[]) {
  try {
    ensureLocalMonthlyData();
    fs.writeFileSync(HISTORICAL_ARCHIVE_FILE, JSON.stringify(checkins, null, 2), "utf-8");
  } catch (err) {
    console.warn("Error writing historical_checkins_archive.json:", err);
  }
}

function normalizeSheetDateInput(dateInput?: string): string {
  if (dateInput && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }
  return getEgyptDateInfo(dateInput).isoDate;
}

function buildTimestampForSheetDate(targetDateInput: string, existingTimestamp?: string): string {
  const targetDateStr = normalizeSheetDateInput(targetDateInput);
  if (existingTimestamp) {
    try {
      const d = new Date(existingTimestamp);
      if (!isNaN(d.getTime()) && getEgyptDateStr(existingTimestamp) === targetDateStr) {
        return existingTimestamp;
      }
    } catch {}
  }
  // 10:00:00Z UTC is 12:00 PM / 1:00 PM in Africa/Cairo (after 08:00 AM duty start and before 19:00 7 PM next-day transition)
  return `${targetDateStr}T10:00:00.000Z`;
}

async function getCheckInsForSheetDate(targetDateInput?: string): Promise<CheckIn[]> {
  const targetDateStr = normalizeSheetDateInput(targetDateInput);
  const now = Date.now();
  const isMonthlyCacheWarm = Boolean(monthlyCheckinsCache && (now - lastMonthlyFetchTime < MONTHLY_CACHE_TTL));

  let monthlyList: CheckIn[] = [];
  let dailyList: CheckIn[] = [];

  const supabase = getSupabase();
  if (!isMonthlyCacheWarm && supabase) {
    // Narrow single-date Supabase query avoids scanning all 30 days on every date filter view
    const [narrowMonthlyRes, dailyRes] = await Promise.all([
      supabase
        .from("monthly_checkins")
        .select(CHECKIN_SLIM_COLUMNS)
        .eq("checkin_date", targetDateStr)
        .order("checkin_timestamp", { ascending: false }),
      readCheckIns(),
    ]);
    dailyList = dailyRes;
    if (!narrowMonthlyRes.error && Array.isArray(narrowMonthlyRes.data) && narrowMonthlyRes.data.length > 0) {
      monthlyList = narrowMonthlyRes.data.map((row: any) => ({
        id: row.doctor_id,
        doctorName: row.doctor_name,
        doctorArabicName: row.doctor_arabic_name || row.doctor_name,
        department: row.department,
        shifts: Array.isArray(row.shifts) ? row.shifts : [],
        timestamp: row.checkin_timestamp,
        mobileNumber: row.mobile_number || "",
      }));
    } else {
      monthlyList = await readMonthlyCheckIns();
    }
  } else {
    [monthlyList, dailyList] = await Promise.all([
      readMonthlyCheckIns(),
      readCheckIns(),
    ]);
  }
  const archiveList = process.env.VERCEL ? [] : readHistoricalArchiveLocal();

  const mergedMap = new Map<string, CheckIn>();

  for (const c of archiveList) {
    if (!c || !c.id) continue;
    const cDate = getEgyptDateStr(c.timestamp);
    if (cDate === targetDateStr) {
      const enriched = enrichCheckIn(c);
      const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
      mergedMap.set(key, enriched);
    }
  }

  for (const c of monthlyList) {
    if (!c || !c.id) continue;
    const cDate = getEgyptDateStr(c.timestamp);
    if (cDate === targetDateStr) {
      const enriched = enrichCheckIn(c);
      const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
      mergedMap.set(key, enriched);
    }
  }

  for (const c of dailyList) {
    if (!c || !c.id) continue;
    const cDate = getEgyptDateStr(c.timestamp);
    if (cDate === targetDateStr) {
      const enriched = enrichCheckIn(c);
      const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
      mergedMap.set(key, enriched);
    }
  }

  return Array.from(mergedMap.values());
}

// Effective Active Today Check-Ins: merges live daily checkins with any pre-scheduled weekly/monthly
// entries for the active hospital sheet date so weekly-scheduled doctors always appear on
// the Live Today Roster and 8:00 AM WhatsApp Daily Excel Sheet.
async function getEffectiveTodayCheckIns(): Promise<CheckIn[]> {
  const activeSheetDate = getEgyptDateInfo().isoDate;
  const [liveDaily, scheduledForToday] = await Promise.all([
    readCheckIns(),
    getCheckInsForSheetDate(activeSheetDate),
  ]);

  const mergedMap = new Map<string, CheckIn>();
  for (const c of scheduledForToday) {
    if (!c || !c.id) continue;
    const enriched = enrichCheckIn(c);
    const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
    mergedMap.set(key, enriched);
  }
  for (const c of liveDaily) {
    if (!c || !c.id) continue;
    const enriched = enrichCheckIn(c);
    const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
    mergedMap.set(key, enriched);
  }

  return Array.from(mergedMap.values());
}

// Query check-ins across a rolling date window (e.g. 7 days for Weekly Doctors Roster Planner)
async function getCheckInsForDateRange(
  dateList: string[],
  filters?: { department?: string; doctorId?: string }
): Promise<Array<CheckIn & { date: string }>> {
  const dateSet = new Set(dateList);
  const activeTodayDate = getEgyptDateInfo().isoDate;
  const now = Date.now();
  const isMonthlyCacheWarm = Boolean(monthlyCheckinsCache && (now - lastMonthlyFetchTime < MONTHLY_CACHE_TTL));

  let rangeRecords: CheckIn[] = [];
  const supabase = getSupabase();
  if (!isMonthlyCacheWarm && supabase && dateList.length > 0) {
    try {
      const { data, error } = await supabase
        .from("monthly_checkins")
        .select(CHECKIN_SLIM_COLUMNS)
        .in("checkin_date", dateList)
        .order("checkin_timestamp", { ascending: false });
      if (!error && Array.isArray(data)) {
        rangeRecords = data.map((row: any) => ({
          id: String(row.doctor_id || "").replace(/^(emp\.|emp)/i, ""),
          doctorName: row.doctor_name,
          doctorArabicName: row.doctor_arabic_name || row.doctor_name,
          department: row.department,
          shifts: Array.isArray(row.shifts) ? row.shifts : [],
          timestamp: row.checkin_timestamp,
          mobileNumber: row.mobile_number || "",
        }));
      } else {
        rangeRecords = await readMonthlyCheckIns();
      }
    } catch (err) {
      console.warn("[Weekly Range] Narrow Supabase range query failed, falling back:", err);
      rangeRecords = await readMonthlyCheckIns();
    }
  } else {
    rangeRecords = await readMonthlyCheckIns();
  }

  const dailyList = dateSet.has(activeTodayDate) ? await readCheckIns() : [];
  const mergedMap = new Map<string, CheckIn & { date: string }>();

  const ingest = (c: CheckIn) => {
    if (!c || !c.id) return;
    const enriched = enrichCheckIn(c);
    const dStr = getEgyptDateStr(enriched.timestamp);
    if (!dateSet.has(dStr)) return;
    if (filters?.doctorId) {
      const targetIdNorm = normalizeId(filters.doctorId.replace(/^(emp\.|emp)/i, ""));
      if (normalizeId(enriched.id) !== targetIdNorm) return;
    }
    if (filters?.department && filters.department !== "All") {
      const targetDept = normalizeDepartment(filters.department);
      if (normalizeDepartment(enriched.department) !== targetDept) return;
    }
    const key = `${normalizeId(enriched.id) || normalizeName(enriched.doctorName)}_${dStr}`;
    mergedMap.set(key, { ...enriched, date: dStr });
  };

  for (const c of rangeRecords) ingest(c);
  for (const c of dailyList) ingest(c);

  return Array.from(mergedMap.values());
}

async function deleteCheckInForDate(
  id: string,
  targetDateInput?: string,
  originalTimestamp?: string
): Promise<boolean> {
  invalidateCheckinsCache();
  invalidateMonthlyCache();

  const cleanId = (id || "").trim().replace(/^(emp\.|emp)/i, "");
  const idNorm = normalizeId(cleanId);
  const targetDateStr = targetDateInput
    ? normalizeSheetDateInput(targetDateInput)
    : originalTimestamp
    ? getEgyptDateStr(originalTimestamp)
    : getEgyptDateInfo().isoDate;

  let removedAny = false;
  const matchingTimestamps = new Set<string>();
  if (originalTimestamp) {
    matchingTimestamps.add(originalTimestamp);
  }

  const localMonthly = readMonthlyCheckInsLocal();
  const filteredMonthly = localMonthly.filter(c => {
    const cDate = getEgyptDateStr(c.timestamp);
    const isMatch = normalizeId(c.id) === idNorm && cDate === targetDateStr;
    if (isMatch) {
      removedAny = true;
      if (c.timestamp) matchingTimestamps.add(c.timestamp);
    }
    return !isMatch;
  });
  if (filteredMonthly.length !== localMonthly.length) {
    writeMonthlyCheckInsLocal(filteredMonthly);
  }

  const localArchive = readHistoricalArchiveLocal();
  if (localArchive.length > 0) {
    const filteredArchive = localArchive.filter(c => {
      const cDate = getEgyptDateStr(c.timestamp);
      const isMatch = normalizeId(c.id) === idNorm && cDate === targetDateStr;
      if (isMatch) {
        removedAny = true;
        if (c.timestamp) matchingTimestamps.add(c.timestamp);
      }
      return !isMatch;
    });
    if (filteredArchive.length !== localArchive.length) {
      writeHistoricalArchiveLocal(filteredArchive);
    }
  }

  const localDaily = readCheckInsLocal();
  const activeSheetDate = getEgyptDateInfo().isoDate;
  const filteredDaily = localDaily.filter(c => {
    const cDate = getEgyptDateStr(c.timestamp);
    const isMatch =
      normalizeId(c.id) === idNorm &&
      (cDate === targetDateStr || targetDateStr === activeSheetDate);
    if (isMatch) {
      removedAny = true;
      if (c.timestamp) matchingTimestamps.add(c.timestamp);
    }
    return !isMatch;
  });
  if (filteredDaily.length !== localDaily.length) {
    writeCheckInsLocal(filteredDaily);
  }

  const supabase = getSupabase();
  if (supabase) {
    try {
      const deleteOps: PromiseLike<any>[] = [
        supabase.from("monthly_checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`).eq("checkin_date", targetDateStr),
        supabase.from("weekly_checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`).eq("checkin_date", targetDateStr),
      ];
      for (const ts of matchingTimestamps) {
        deleteOps.push(
          supabase.from("monthly_checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`).eq("checkin_timestamp", ts),
          supabase.from("weekly_checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`).eq("checkin_timestamp", ts)
        );
      }
      if (targetDateStr === activeSheetDate || filteredDaily.length !== localDaily.length) {
        deleteOps.push(
          supabase.from("checkins").delete().or(`doctor_id.eq.${cleanId},doctor_id.eq.${id}`)
        );
      }
      await Promise.all(deleteOps);
      removedAny = true;
    } catch (err) {
      console.error("[Supabase] deleteCheckInForDate failed:", err);
    }
  }

  return removedAny;
}

async function upsertCheckInForDate(
  checkin: CheckIn,
  targetDateInput?: string,
  options?: {
    originalId?: string;
    originalDate?: string;
    originalTimestamp?: string;
    syncMasterProfile?: boolean;
  }
): Promise<CheckIn> {
  invalidateCheckinsCache();
  invalidateMonthlyCache();

  const targetDateStr = normalizeSheetDateInput(targetDateInput || (checkin.timestamp ? getEgyptDateStr(checkin.timestamp) : undefined));
  const cleanId = (checkin.id || "").trim().replace(/^(emp\.|emp)/i, "");
  const origCleanId = options?.originalId ? options.originalId.trim().replace(/^(emp\.|emp)/i, "") : "";
  const origDateStr = options?.originalDate
    ? normalizeSheetDateInput(options.originalDate)
    : options?.originalTimestamp
    ? getEgyptDateStr(options.originalTimestamp)
    : targetDateStr;

  // 1. If doctor ID or target date was changed during edit, remove old check-in record first
  if (
    (origCleanId && normalizeId(origCleanId) !== normalizeId(cleanId)) ||
    (origDateStr && origDateStr !== targetDateStr)
  ) {
    await deleteCheckInForDate(origCleanId || cleanId, origDateStr, options?.originalTimestamp);
  }

  // 2. Normalize department and shifts
  let finalShifts = Array.isArray(checkin.shifts) ? [...checkin.shifts] : ["Morning shift"];
  if (
    finalShifts.length === 3 &&
    finalShifts.includes("Morning shift") &&
    finalShifts.includes("Evening shift") &&
    finalShifts.includes("Night shift")
  ) {
    finalShifts = ["24 shift"];
  }

  const canonicalDept = normalizeDepartment(checkin.department || "General Surgery");
  const resolvedTimestamp = buildTimestampForSheetDate(
    targetDateStr,
    origDateStr === targetDateStr ? (options?.originalTimestamp || checkin.timestamp) : checkin.timestamp
  );

  // 3. Optionally sync physician profile (Name, Arabic Name, Department, Mobile) to Master Database
  if (options?.syncMasterProfile !== false) {
    await saveCustomDoctorRecord({
      originalId: origCleanId || cleanId,
      id: cleanId,
      name: (checkin.doctorName || "").trim(),
      arabicName: (checkin.doctorArabicName || checkin.doctorName || "").trim(),
      department: canonicalDept,
      mobileNumber: (checkin.mobileNumber || "").trim(),
    });
  }

  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(checkin.doctorName || "");
  const docInDb = DOCTORS_BY_ID_MAP.get(idKey) || DOCTORS_BY_NAME_MAP.get(nameKey);

  const hasArabic = (s?: string) => Boolean(s && /[\u0600-\u06FF]/.test(s));
  let resolvedArabicName = (checkin.doctorArabicName || "").trim();
  if (docInDb?.arabicName && hasArabic(docInDb.arabicName) && !hasArabic(resolvedArabicName)) {
    resolvedArabicName = docInDb.arabicName;
  }

  const resolvedMobile =
    checkin.mobileNumber !== undefined && String(checkin.mobileNumber).trim() !== ""
      ? String(checkin.mobileNumber).trim()
      : (docInDb?.mobileNumber || mobileNumbersByCodeMap.get(idKey) || mobileNumbersByNameMap.get(nameKey) || "");

  const normalizedCheckIn: CheckIn = {
    id: cleanId,
    doctorName: (checkin.doctorName || docInDb?.name || "").trim(),
    doctorArabicName: resolvedArabicName || (docInDb?.arabicName || checkin.doctorName || "").trim(),
    department: canonicalDept,
    shifts: finalShifts,
    timestamp: resolvedTimestamp,
    mobileNumber: resolvedMobile,
  };

  // Collect any existing timestamps for this doctor on targetDateStr so Supabase cleanup is exact
  const existingTimestamps = new Set<string>();
  if (options?.originalTimestamp && origDateStr === targetDateStr) {
    existingTimestamps.add(options.originalTimestamp);
  }
  const localMonthly = readMonthlyCheckInsLocal();
  for (const c of localMonthly) {
    if (normalizeId(c.id) === idKey && getEgyptDateStr(c.timestamp) === targetDateStr && c.timestamp) {
      existingTimestamps.add(c.timestamp);
    }
  }

  // 4. Update Supabase monthly_checkins and weekly_checkins
  const supabase = getSupabase();
  if (supabase) {
    try {
      const payload = {
        doctor_id: cleanId,
        doctor_name: normalizedCheckIn.doctorName,
        doctor_arabic_name: normalizedCheckIn.doctorArabicName,
        department: normalizedCheckIn.department,
        shifts: normalizedCheckIn.shifts,
        mobile_number: normalizedCheckIn.mobileNumber || "",
        checkin_timestamp: normalizedCheckIn.timestamp,
        checkin_date: targetDateStr,
      };

      // Clean up any pre-existing row for this doctor on targetDateStr (including rows with 7PM-shifted timestamps)
      for (const ts of existingTimestamps) {
        if (ts !== normalizedCheckIn.timestamp) {
          await Promise.all([
            supabase.from("monthly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_timestamp", ts),
            supabase.from("weekly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_timestamp", ts),
          ]);
        }
      }

      const { error: upsertErr } = await supabase
        .from("monthly_checkins")
        .upsert(payload, { onConflict: "doctor_id,checkin_date" });

      if (upsertErr) {
        await supabase.from("monthly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_date", targetDateStr);
        await supabase.from("monthly_checkins").insert(payload);
      }

      try {
        const { error: wkErr } = await supabase
          .from("weekly_checkins")
          .upsert(payload, { onConflict: "doctor_id,checkin_date" });
        if (wkErr) {
          await supabase.from("weekly_checkins").delete().eq("doctor_id", cleanId).eq("checkin_date", targetDateStr);
          await supabase.from("weekly_checkins").insert(payload);
        }
      } catch {}
    } catch (err) {
      console.error("[Supabase] upsertCheckInForDate failed:", err);
    }
  }

  // 5. Update local monthly_checkins.json & weekly_checkins.json
  const filteredMonthly = localMonthly.filter(c => {
    const cDate = getEgyptDateStr(c.timestamp);
    return !(normalizeId(c.id) === idKey && cDate === targetDateStr);
  });
  filteredMonthly.push(normalizedCheckIn);
  const prunedMonthly = await pruneMonthlyCheckInsTo30Days(filteredMonthly);
  writeMonthlyCheckInsLocal(prunedMonthly);

  // Also update historical archive if targetDateStr is in archive
  const localArchive = readHistoricalArchiveLocal();
  if (localArchive.some(c => getEgyptDateStr(c.timestamp) === targetDateStr)) {
    const filteredArchive = localArchive.filter(c => {
      const cDate = getEgyptDateStr(c.timestamp);
      return !(normalizeId(c.id) === idKey && cDate === targetDateStr);
    });
    filteredArchive.push(normalizedCheckIn);
    writeHistoricalArchiveLocal(filteredArchive);
  }

  // 6. If targetDateStr is the active daily sheet date (or if this doctor has an active check-in for targetDateStr), sync to active checkins!
  const activeSheetDate = getEgyptDateInfo().isoDate;
  const localDaily = readCheckInsLocal();
  const hasActiveOnSameDate = localDaily.some(
    c => normalizeId(c.id) === idKey && getEgyptDateStr(c.timestamp) === targetDateStr
  );
  if (targetDateStr === activeSheetDate || hasActiveOnSameDate) {
    await addCheckIn(normalizedCheckIn);
  }

  invalidateCheckinsCache();
  invalidateMonthlyCache();
  return enrichCheckIn(normalizedCheckIn);
}

// API Endpoints
app.get("/header_bg.png", (req, res) => {
  // Support Node.js backend parameters: query parameters for responsive sizing (?w=600 or ?size=compact)
  const widthParam = parseInt(String(req.query.w || req.query.width || ""), 10);
  const sizeParam = String(req.query.size || "").toLowerCase();
  const wantsCompact = (widthParam > 0 && widthParam <= 600) || sizeParam === "compact" || sizeParam === "mobile";

  // Set high-performance HTTP cache headers to prevent bandwidth waste
  res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
  res.setHeader("Content-Type", "image/png");

  // Candidate paths in prioritized resolution order
  const candidatePaths = wantsCompact
    ? [
        path.join(process.cwd(), "public", "header_bg_compact.png"),
        path.join(process.cwd(), "public", "header_bg.png"),
        path.join(process.cwd(), "header_bg.png"),
        path.join(process.cwd(), "dist", "header_bg.png")
      ]
    : [
        path.join(process.cwd(), "public", "header_bg.png"),
        path.join(process.cwd(), "header_bg.png"),
        path.join(process.cwd(), "dist", "header_bg.png")
      ];

  for (const filePath of candidatePaths) {
    if (fs.existsSync(filePath)) {
      res.sendFile(filePath, { maxAge: "7d", etag: true, lastModified: true });
      return;
    }
  }
  
  // If no physical file, serve a beautiful, modern high-fidelity dark-emerald hospital OS theme banner as SVG
  const svg = `<svg width="1920" height="120" viewBox="0 0 1920 120" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <!-- Background Linear Gradient -->
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#021c17" />
        <stop offset="50%" stop-color="#063b30" />
        <stop offset="100%" stop-color="#041f1a" />
      </linearGradient>
      
      <!-- Tech Grid Pattern -->
      <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
        <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#10b981" stroke-width="0.5" opacity="0.08" />
      </pattern>
      
      <!-- Subtle diagonal lines -->
      <pattern id="diagonal" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="10" stroke="#10b981" stroke-width="0.5" opacity="0.04" />
      </pattern>

      <!-- Glow Filters -->
      <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="30" result="blur" />
        <feComposite in="SourceGraphic" in2="blur" operator="over" />
      </filter>
    </defs>

    <!-- Base Gradient Rect -->
    <rect width="1920" height="120" fill="url(#bgGrad)" />

    <!-- Patterns -->
    <rect width="1920" height="120" fill="url(#grid)" />
    <rect width="1920" height="120" fill="url(#diagonal)" />

    <!-- Abstract Medical/Pulse Waves (Dynamic Bezier curves) -->
    <!-- Wave 1 (Teal/Emerald pulse) -->
    <path d="M 0 80 Q 250 120, 500 60 T 1000 70 T 1500 50 T 1920 80 L 1920 120 L 0 120 Z" fill="#10b981" opacity="0.04" />
    <path d="M 0 60 Q 300 20, 600 80 T 1200 40 T 1800 90 T 1920 50" fill="none" stroke="#10b981" stroke-width="1.5" stroke-dasharray="1 5" opacity="0.15" />
    
    <!-- Heartbeat pulse wave (glowing line) -->
    <path d="M -50 60 L 300 60 L 330 60 L 340 30 L 350 90 L 360 10 L 370 70 L 380 60 L 410 60 L 800 60 L 820 60 L 830 20 L 840 100 L 850 0 L 860 75 L 870 60 L 900 60 L 1400 60 L 1420 60 L 1430 40 L 1440 90 L 1450 20 L 1460 70 L 1470 60 L 1970 60" 
          fill="none" stroke="#34d399" stroke-width="2" opacity="0.25" filter="url(#glow)" />

    <!-- Tech HUD Elements in top corners -->
    <circle cx="100" cy="30" r="4" fill="#34d399" opacity="0.4" />
    <circle cx="100" cy="30" r="12" fill="none" stroke="#34d399" stroke-width="1" opacity="0.2" />
    <line x1="120" y1="30" x2="220" y2="30" stroke="#34d399" stroke-width="1" opacity="0.15" />
    
    <circle cx="1820" cy="30" r="3" fill="#34d399" opacity="0.4" />
    <circle cx="1820" cy="30" r="8" fill="none" stroke="#34d399" stroke-width="1" opacity="0.2" />
    <line x1="1700" y1="30" x2="1800" y2="30" stroke="#34d399" stroke-width="1" opacity="0.15" />

    <!-- Ambient glowing light spots -->
    <circle cx="300" cy="60" r="150" fill="#10b981" opacity="0.1" filter="url(#glow)" />
    <circle cx="1500" cy="40" r="180" fill="#047857" opacity="0.12" filter="url(#glow)" />
  </svg>`;

  res.setHeader("Content-Type", "image/svg+xml");
  res.send(svg);
});

// Endpoint serving the official Elite logo PNG with caching headers
app.get("/elite_logo.png", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
  res.setHeader("Content-Type", "image/png");
  const candidatePaths = [
    path.join(process.cwd(), "public", "elite_logo.png"),
    path.join(process.cwd(), "elite_logo.png"),
    path.join(process.cwd(), "dist", "elite_logo.png")
  ];
  for (const filePath of candidatePaths) {
    if (fs.existsSync(filePath)) {
      res.sendFile(filePath, { maxAge: "7d", etag: true, lastModified: true });
      return;
    }
  }
  res.status(404).send("Logo not found");
});

// Helper to escape XML characters for safe SVG text embedding
function escapeXml(unsafe: string): string {
  return String(unsafe || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Memory cache for user-included header image to eliminate repeated disk I/O
let cachedHeaderBgBase64: string | null = null;
let cachedEliteLogoBase64: string | null = null;
let compiledAssetsLoaded = false;

async function preloadCompiledAssets(): Promise<void> {
  if (compiledAssetsLoaded) return;
  compiledAssetsLoaded = true;
  try {
    const mod = await import("./src/data/compiledAssets.js");
    if (!cachedHeaderBgBase64 && typeof mod.COMPILED_HEADER_BG_BASE64 === "string" && mod.COMPILED_HEADER_BG_BASE64.length > 0) {
      cachedHeaderBgBase64 = mod.COMPILED_HEADER_BG_BASE64;
    }
    if (!cachedEliteLogoBase64 && typeof mod.COMPILED_ELITE_LOGO_BASE64 === "string" && mod.COMPILED_ELITE_LOGO_BASE64.length > 0) {
      cachedEliteLogoBase64 = mod.COMPILED_ELITE_LOGO_BASE64;
    }
  } catch (err) {
    console.warn("[Elite Server] Could not dynamically load compiledAssets:", err);
  }
}

function getHeaderBgBase64(): string {
  if (cachedHeaderBgBase64) return cachedHeaderBgBase64;
  const candidatePaths = [
    path.join(process.cwd(), "public", "header_bg.png"),
    path.join(process.cwd(), "header_bg.png"),
    path.join(process.cwd(), "dist", "header_bg.png")
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      try {
        cachedHeaderBgBase64 = fs.readFileSync(p).toString("base64");
        return cachedHeaderBgBase64;
      } catch (err) {
        console.error("Error reading header_bg.png:", err);
      }
    }
  }
  return "";
}

// Memory cache for elite_logo.png transparent emblem
function getEliteLogoBase64(): string {
  if (cachedEliteLogoBase64) return cachedEliteLogoBase64;
  const candidatePaths = [
    path.join(process.cwd(), "public", "elite_logo.png"),
    path.join(process.cwd(), "elite_logo.png"),
    path.join(process.cwd(), "dist", "elite_logo.png")
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      try {
        cachedEliteLogoBase64 = fs.readFileSync(p).toString("base64");
        return cachedEliteLogoBase64;
      } catch (err) {
        console.error("Error reading elite_logo.png:", err);
      }
    }
  }
  return "";
}

const ARABIC_TO_ENGLISH_WEEKDAYS: Record<string, string> = {
  "السبت": "Saturday",
  "الأحد": "Sunday",
  "الاحد": "Sunday",
  "الإثنين": "Monday",
  "الاثنين": "Monday",
  "الثلاثاء": "Tuesday",
  "الأربعاء": "Wednesday",
  "الاربعاء": "Wednesday",
  "الخميس": "Thursday",
  "الجمعة": "Friday"
};

interface EgyptDateOptions {
  autoReset?: boolean;
  cutoff?: string; // e.g. "18:30" (6:30 PM Cairo Time)
  nextDay?: boolean;
}

// Helper to get localized Egypt (Africa/Cairo) weekday and formatted date
function getEgyptDateInfo(dateInput?: string | Date, options?: EgyptDateOptions) {
  let d: Date;
  let isExplicitDate = false;
  if (!dateInput) {
    d = new Date();
  } else if (typeof dateInput === "string") {
    const trimmed = dateInput.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      d = new Date(trimmed + "T12:00:00+02:00");
      isExplicitDate = true;
    } else {
      // Support DD/MM/YYYY or DD-MM-YYYY (e.g. 08/10/2026) to prevent US MM/DD swap
      const ddmmyyyy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
      if (ddmmyyyy) {
        const day = ddmmyyyy[1].padStart(2, "0");
        const month = ddmmyyyy[2].padStart(2, "0");
        const year = ddmmyyyy[3];
        d = new Date(`${year}-${month}-${day}T12:00:00+02:00`);
        isExplicitDate = true;
      } else {
        d = new Date(trimmed);
        if (!isNaN(d.getTime())) isExplicitDate = true;
      }
    }
  } else {
    d = dateInput;
    isExplicitDate = true;
  }
  if (isNaN(d.getTime())) {
    d = new Date();
    isExplicitDate = false;
  }

  // Handle autoReset / nextDay when date is not explicitly locked, or when options.nextDay is requested
  const autoReset = options?.autoReset !== false;
  const nextDayExplicit = options?.nextDay === true;

  if (nextDayExplicit) {
    d.setDate(d.getDate() + 1);
  } else if (!isExplicitDate && autoReset) {
    // Check if current time in Egypt is past the reset cutoff (default 18:30 / 6:30 PM Cairo Time)
    const cutoffStr = options?.cutoff || "18:30";
    const [cHourStr, cMinStr] = cutoffStr.split(":");
    const cutoffHour = parseInt(cHourStr || "18", 10);
    const cutoffMin = parseInt(cMinStr || "30", 10);

    const nowInEgypt = new Date();
    const egyptHourStr = nowInEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
    const egyptMinStr = nowInEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", minute: "numeric" });
    const curEgyptHour = parseInt(egyptHourStr, 10) || 0;
    const curEgyptMin = parseInt(egyptMinStr, 10) || 0;

    const isAfterReset = curEgyptHour > cutoffHour || (curEgyptHour === cutoffHour && curEgyptMin >= cutoffMin);
    if (isAfterReset) {
      d.setDate(d.getDate() + 1);
    }
  }

  const arabicWeekday = new Intl.DateTimeFormat("ar-EG", {
    weekday: "long",
    timeZone: "Africa/Cairo"
  }).format(d);

  const englishWeekday = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    timeZone: "Africa/Cairo"
  }).format(d);

  const formattedDate = new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Africa/Cairo"
  }).format(d);

  const isoDate = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Africa/Cairo"
  }).format(d);

  return { arabicWeekday, englishWeekday, formattedDate, isoDate };
}

interface SheetHeaderOptions {
  title?: string;
  day?: string;
  date?: string;
  englishWeekday?: string;
  subTitle?: string;
  width?: number;
  height?: number;
  autoReset?: boolean;
  cutoff?: string;
  nextDay?: boolean;
}

// Build header SVG integrating user-provided picture with words: "الأطباء المتواجدين عن يوم [اليوم] [التاريخ]"
function buildSheetHeaderSvg(options: SheetHeaderOptions = {}): string {
  const dateInfo = getEgyptDateInfo(options.date, {
    autoReset: options.autoReset,
    cutoff: options.cutoff,
    nextDay: options.nextDay
  });
  const arabicWeekday = options.day && options.day.trim() ? options.day.trim() : dateInfo.arabicWeekday;
  const formattedDate = options.date && options.date.trim() ? options.date.trim() : dateInfo.formattedDate;

  // Resolve englishWeekday with absolute accuracy: check explicit options, Arabic mapping, or dateInfo
  let englishWeekday = options.englishWeekday && options.englishWeekday.trim() ? options.englishWeekday.trim() : "";
  if (!englishWeekday && arabicWeekday) {
    const cleanAr = arabicWeekday.replace(/^يوم\s+/, "").trim();
    if (ARABIC_TO_ENGLISH_WEEKDAYS[cleanAr]) {
      englishWeekday = ARABIC_TO_ENGLISH_WEEKDAYS[cleanAr];
    }
  }
  if (!englishWeekday) {
    englishWeekday = dateInfo.englishWeekday;
  }

  // De-duplicate Arabic title: ensure "الأطباء المتواجدين عن يوم [اليوم] [التاريخ]" appears strictly once
  let fullArabicTitle = "";
  const basePrefix = "الأطباء المتواجدين عن يوم";
  if (options.title && options.title.trim()) {
    let t = options.title.trim();
    if (t.includes(formattedDate) || t.includes(arabicWeekday)) {
      fullArabicTitle = t;
    } else {
      fullArabicTitle = `${t} ${arabicWeekday} ${formattedDate}`;
    }
  } else {
    fullArabicTitle = `${basePrefix} ${arabicWeekday} ${formattedDate}`;
  }

  // Scrub any duplicate weekday or date tokens
  const token = `${arabicWeekday} ${formattedDate}`;
  while (fullArabicTitle.includes(`${token} ${token}`)) {
    fullArabicTitle = fullArabicTitle.replace(`${token} ${token}`, token);
  }
  while (fullArabicTitle.includes(`${arabicWeekday} ${arabicWeekday}`)) {
    fullArabicTitle = fullArabicTitle.replace(`${arabicWeekday} ${arabicWeekday}`, arabicWeekday);
  }
  while (fullArabicTitle.includes(`${formattedDate} ${formattedDate}`)) {
    fullArabicTitle = fullArabicTitle.replace(`${formattedDate} ${formattedDate}`, formattedDate);
  }

  const subTitle = options.subTitle || `Attending Physicians • ${englishWeekday}, ${formattedDate}`;

  const width = Number(options.width) || 1200;
  const height = Number(options.height) || 150;
  const b64 = getHeaderBgBase64();

  const imageElement = b64
    ? `<image href="data:image/png;base64,${b64}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" />`
    : `<rect width="${width}" height="${height}" fill="#063b30" />`;

  // Left badge: x=30, y=26, width=220, height=98, rx=10 (ends at x=250)
  // Right badge: x=width-128=1072, y=26, width=98, height=98, rx=10 (ends at x=1170, 30px right margin)
  // Center between badges: (250 + 1072) / 2 = 661
  const centerX = Math.round((250 + (width - 128)) / 2);

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="headerGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#021c17" stop-opacity="0.95" />
      <stop offset="25%" stop-color="#063b30" stop-opacity="0.82" />
      <stop offset="65%" stop-color="#0a4d3f" stop-opacity="0.75" />
      <stop offset="100%" stop-color="#063b30" stop-opacity="0.92" />
    </linearGradient>
    <filter id="shadow" x="-5%" y="-5%" width="110%" height="110%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-opacity="0.5"/>
    </filter>
    <clipPath id="roundedClip">
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" ry="8" />
    </clipPath>
  </defs>

  <g clip-path="url(#roundedClip)">
    ${imageElement}
    <rect x="0" y="0" width="${width}" height="${height}" fill="url(#headerGrad)" opacity="0.82" />
    <rect x="0" y="0" width="${width}" height="3" fill="#10b981" />
    <rect x="0" y="${height - 2}" width="${width}" height="2" fill="#0f766e" />
    <path d="M 0 ${height - 25} L 150 ${height - 25} L 165 ${height - 40} L 175 ${height - 10} L 185 ${height - 45} L 195 ${height - 20} L 205 ${height - 25} L ${width - 250} ${height - 25} L ${width - 235} ${height - 45} L ${width - 225} ${height - 15} L ${width - 215} ${height - 35} L ${width - 205} ${height - 25} L ${width} ${height - 25}" 
          fill="none" stroke="#34d399" stroke-width="1.5" opacity="0.35" />

    <!-- Left Brand Badge / Logo Pill -->
    <g transform="translate(30, 26)">
      <rect x="0" y="0" width="220" height="98" rx="10" fill="rgba(2, 28, 23, 0.75)" stroke="#10b981" stroke-width="1" stroke-opacity="0.3" filter="url(#shadow)" />
      <text x="110" y="38" font-family="'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="20" font-weight="900" fill="#ffffff" text-anchor="middle" letter-spacing="3">ELITE</text>
      <text x="110" y="58" font-family="'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="10" font-weight="700" fill="#34d399" text-anchor="middle" letter-spacing="2">HOSPITAL SYSTEM</text>
      <line x1="30" y1="68" x2="190" y2="68" stroke="#10b981" stroke-width="0.8" opacity="0.4" />
      <text x="110" y="84" font-family="'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="10" font-weight="600" fill="#a7f3d0" text-anchor="middle">PHYSICIAN ROSTER</text>
    </g>

    <!-- Center Title Area: Balanced & Symmetric with 180px+ clear margin on each side -->
    <g transform="translate(${centerX}, 0)">
      <text x="0" y="62" font-family="'Cairo', 'Segoe UI', Tahoma, 'Traditional Arabic', Arial, sans-serif" font-size="24" font-weight="800" fill="#ffffff" text-anchor="middle" filter="url(#shadow)">
        ${escapeXml(fullArabicTitle)}
      </text>
      <text x="0" y="94" font-family="'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif" font-size="14" font-weight="700" fill="#6ee7b7" text-anchor="middle">
        ${escapeXml(subTitle)}
      </text>
    </g>

    <!-- Right-aligned Elite Hospital Emblem Badge: Symmetrically aligned with left badge (y=26, height=98, rx=10) -->
    <g transform="translate(${width - 128}, 26)">
      <rect x="0" y="0" width="98" height="98" rx="10" fill="rgba(2, 28, 23, 0.75)" stroke="#10b981" stroke-width="1" stroke-opacity="0.3" filter="url(#shadow)" />
      ${getEliteLogoBase64() ? `<image href="data:image/png;base64,${getEliteLogoBase64()}" x="12" y="12" width="74" height="74" preserveAspectRatio="xMidYMid meet" />` : ''}
    </g>
  </g>
</svg>`;
}

// Endpoint supporting Node.js backend parameters (?date=..., ?day=..., ?title=..., ?w=..., ?h=..., ?format=..., ?autoReset=..., ?cutoff=..., ?nextDay=...)
app.get(["/api/sheet-header.svg", "/sheet-header.svg", "/api/header.svg"], async (req, res) => {
  await preloadCompiledAssets();
  const widthParam = parseInt(String(req.query.w || req.query.width || "1200"), 10) || 1200;
  const heightParam = parseInt(String(req.query.h || req.query.height || "150"), 10) || 150;
  const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : undefined;
  const dayParam = typeof req.query.day === "string" ? req.query.day.trim() : (typeof req.query.weekday === "string" ? req.query.weekday.trim() : undefined);
  const englishWeekdayParam = typeof req.query.englishWeekday === "string" 
    ? req.query.englishWeekday.trim() 
    : (typeof req.query.enDay === "string" ? req.query.enDay.trim() : (typeof req.query.enWeekday === "string" ? req.query.enWeekday.trim() : undefined));
  const titleParam = typeof req.query.title === "string" ? req.query.title.trim() : undefined;
  const subTitleParam = typeof req.query.subTitle === "string" ? req.query.subTitle.trim() : undefined;
  const formatParam = String(req.query.format || "").toLowerCase();
  const autoResetParam = req.query.autoReset !== "false";
  const cutoffParam = typeof req.query.cutoff === "string" ? req.query.cutoff.trim() : "18:30";
  const nextDayParam = req.query.nextDay === "true" || req.query.afterReset === "true";

  const svg = buildSheetHeaderSvg({
    title: titleParam,
    day: dayParam,
    date: dateParam,
    englishWeekday: englishWeekdayParam,
    subTitle: subTitleParam,
    width: widthParam,
    height: heightParam,
    autoReset: autoResetParam,
    cutoff: cutoffParam,
    nextDay: nextDayParam
  });

  if (formatParam === "json") {
    const dateInfo = getEgyptDateInfo(dateParam, {
      autoReset: autoResetParam,
      cutoff: cutoffParam,
      nextDay: nextDayParam
    });
    const day = dayParam || dateInfo.arabicWeekday;
    const date = dateParam || dateInfo.formattedDate;
    const englishWeekday = englishWeekdayParam || ARABIC_TO_ENGLISH_WEEKDAYS[day.replace(/^يوم\s+/, "").trim()] || dateInfo.englishWeekday;
    const title = titleParam || "الأطباء المتواجدين عن يوم";
    res.json({
      svg,
      title,
      day,
      date,
      englishWeekday,
      fullTitle: `${title} ${day} ${date}`
    });
    return;
  }

  res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=43200");
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  res.send(svg);
});

// JSON / Metadata endpoint for sheet header parameters
app.get("/api/sheet-header", async (req, res) => {
  await preloadCompiledAssets();
  const format = String(req.query.format || "").toLowerCase();
  if (format === "svg") {
    const queryStr = new URLSearchParams(req.query as any).toString();
    res.redirect(`/api/sheet-header.svg?${queryStr}`);
    return;
  }

  const widthParam = parseInt(String(req.query.w || req.query.width || "1200"), 10) || 1200;
  const heightParam = parseInt(String(req.query.h || req.query.height || "150"), 10) || 150;
  const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : undefined;
  const dayParam = typeof req.query.day === "string" ? req.query.day.trim() : (typeof req.query.weekday === "string" ? req.query.weekday.trim() : undefined);
  const englishWeekdayParam = typeof req.query.englishWeekday === "string" 
    ? req.query.englishWeekday.trim() 
    : (typeof req.query.enDay === "string" ? req.query.enDay.trim() : (typeof req.query.enWeekday === "string" ? req.query.enWeekday.trim() : undefined));
  const titleParam = typeof req.query.title === "string" ? req.query.title.trim() : undefined;
  const subTitleParam = typeof req.query.subTitle === "string" ? req.query.subTitle.trim() : undefined;
  const autoResetParam = req.query.autoReset !== "false";
  const cutoffParam = typeof req.query.cutoff === "string" ? req.query.cutoff.trim() : "18:30";
  const nextDayParam = req.query.nextDay === "true" || req.query.afterReset === "true";

  const dateInfo = getEgyptDateInfo(dateParam, {
    autoReset: autoResetParam,
    cutoff: cutoffParam,
    nextDay: nextDayParam
  });
  const arabicWeekday = dayParam || dateInfo.arabicWeekday;
  const formattedDate = dateParam || dateInfo.formattedDate;
  const englishWeekday = englishWeekdayParam || ARABIC_TO_ENGLISH_WEEKDAYS[arabicWeekday.replace(/^يوم\s+/, "").trim()] || dateInfo.englishWeekday;
  const title = titleParam || "الأطباء المتواجدين عن يوم";
  const fullTitle = `${title} ${arabicWeekday} ${formattedDate}`;

  const svg = buildSheetHeaderSvg({
    title,
    day: arabicWeekday,
    date: formattedDate,
    englishWeekday,
    subTitle: subTitleParam,
    width: widthParam,
    height: heightParam,
    autoReset: autoResetParam,
    cutoff: cutoffParam,
    nextDay: nextDayParam
  });

  res.json({
    svg,
    title,
    day: arabicWeekday,
    date: formattedDate,
    englishWeekday,
    fullTitle
  });
});

// Interface for daily sheet generation options
interface DailySheetGenOptions {
  dateParam?: string;
  dayParam?: string;
  titleParam?: string;
  autoReset?: boolean;
  cutoff?: string;
  nextDay?: boolean;
  headerBase64?: string;
}

interface PreparedDailySheetData {
  dateInfo: ReturnType<typeof getEgyptDateInfo>;
  checkins: CheckIn[];
  grouped: { [key: string]: CheckIn[] };
  arabicWeekday: string;
  englishWeekday: string;
  formattedDate: string;
  fullTitle: string;
  totalCheckins: number;
  departmentsCount: number;
}

// Shared data loader for both Excel (.xlsx) and JPEG (.jpg) daily roster generators
async function prepareDailySheetData(options: DailySheetGenOptions = {}): Promise<PreparedDailySheetData> {
  const autoReset = options.autoReset !== false;
  const cutoff = options.cutoff || "18:30";
  const nextDay = options.nextDay === true;
  const title = options.titleParam || "الأطباء المتواجدين عن يوم";

  const dateInfo = getEgyptDateInfo(options.dateParam, {
    autoReset,
    cutoff,
    nextDay
  });

  let checkins: CheckIn[] = [];
  if (options.dateParam) {
    checkins = await getCheckInsForSheetDate(dateInfo.isoDate);
  } else {
    checkins = await getEffectiveTodayCheckIns();
    if (checkins.length === 0) {
      checkins = await getCheckInsForSheetDate(dateInfo.isoDate);
    }
  }

  const arabicWeekday = options.dayParam || dateInfo.arabicWeekday;
  const englishWeekday = dateInfo.englishWeekday;
  const formattedDate = dateInfo.formattedDate;
  const fullTitle = `${title} ${arabicWeekday} ${formattedDate}`;

  // Group by specialty
  const grouped: { [key: string]: CheckIn[] } = {};
  checkins.forEach((c) => {
    if (!grouped[c.department]) grouped[c.department] = [];
    grouped[c.department].push(c);
  });

  return {
    dateInfo,
    checkins,
    grouped,
    arabicWeekday,
    englishWeekday,
    formattedDate,
    fullTitle,
    totalCheckins: checkins.length,
    departmentsCount: Object.keys(grouped).length
  };
}

// Reusable function to build the daily sheet Excel workbook buffer
async function buildDailySheetWorkbook(
  options: DailySheetGenOptions = {},
  preloadedData?: PreparedDailySheetData
) {
  const prepared = preloadedData || (await prepareDailySheetData(options));
  const { dateInfo, grouped, arabicWeekday, formattedDate, fullTitle, totalCheckins, departmentsCount } = prepared;

  await preloadCompiledAssets();
  const ExcelJS = await getExcelJS();
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Roster Report", {
    views: [{ showGridLines: true }]
  });

  worksheet.columns = [
    { key: "id", width: 18 },
    { key: "timestamp", width: 22 },
    { key: "arabicName", width: 35 },
    { key: "speciality", width: 25 },
    { key: "shift", width: 22 },
    { key: "mobileNumber", width: 22 }
  ];

  for (let r = 1; r <= 5; r++) {
    worksheet.getRow(r).height = 25;
  }

  worksheet.mergeCells(2, 1, 4, 6);
  const titleCell = worksheet.getCell("A2");
  titleCell.value = fullTitle;
  titleCell.font = { name: "Segoe UI", size: 16, bold: true, color: { argb: "FF063B30" } };
  titleCell.alignment = { horizontal: "center", vertical: "middle" };

  // Priority: 1) explicit options.headerBase64, 2) cached client-rendered retina PNG (only if today's date), 3) bundled header_bg.png
  const isTodayDate = dateInfo.isoDate === getEgyptDateInfo().isoDate;
  const rawHeaderImgB64 =
    options.headerBase64 ||
    (isTodayDate ? LATEST_RENDERED_HEADER_BASE64 : "") ||
    getHeaderBgBase64();
  if (rawHeaderImgB64) {
    try {
      const cleanB64 = rawHeaderImgB64.replace(/^data:image\/png;base64,/, "");
      const imgId = workbook.addImage({
        base64: cleanB64,
        extension: "png"
      });
      worksheet.addImage(imgId, "A1:F5");
    } catch (err) {
      console.warn("Error embedding header image into Excel worksheet:", err);
    }
  }

  worksheet.getRow(6).height = 10;

  const headerRow = worksheet.getRow(7);
  headerRow.height = 32;
  headerRow.values = ["ID", "Timestamp", "Arabic name", "Speciality", "shift", "Phone Number"];
  headerRow.eachCell((cell) => {
    cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: true, size: 11 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6EE7B7" } };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = {
      top: { style: "thin", color: { argb: "FF34D399" } },
      left: { style: "thin", color: { argb: "FF34D399" } },
      bottom: { style: "thin", color: { argb: "FF34D399" } },
      right: { style: "thin", color: { argb: "FF34D399" } }
    };
  });

  let currentRowNum = 8;
  Object.keys(grouped).forEach((dept) => {
    const sepRow = worksheet.getRow(currentRowNum);
    sepRow.height = 26;
    worksheet.mergeCells(currentRowNum, 1, currentRowNum, 6);
    sepRow.getCell(1).value = `■ ${dept} ■`;
    sepRow.eachCell((cell) => {
      cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: true, size: 11 };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA7F3D0" } };
      cell.alignment = { horizontal: "center", vertical: "middle" };
      cell.border = {
        top: { style: "thin", color: { argb: "FF6EE7B7" } },
        left: { style: "thin", color: { argb: "FF6EE7B7" } },
        bottom: { style: "thin", color: { argb: "FF6EE7B7" } },
        right: { style: "thin", color: { argb: "FF6EE7B7" } }
      };
    });
    currentRowNum++;

    grouped[dept].forEach((c, idx) => {
      const row = worksheet.getRow(currentRowNum);
      row.height = 22;
      row.values = [
        c.id,
        formatTimestampForDisplay(c.timestamp),
        c.doctorArabicName,
        c.department,
        Array.isArray(c.shifts) ? c.shifts.join(" + ") : (c.shifts || ""),
        c.mobileNumber || "N/A"
      ];
      const isEven = idx % 2 === 0;
      const rowBgColor = isEven ? "FFFFFFFF" : "FFF0FDF9";
      row.eachCell((cell, colNumber) => {
        cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: colNumber !== 2, size: 10 };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: rowBgColor } };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        cell.border = {
          top: { style: "thin", color: { argb: "FFCBDAD5" } },
          left: { style: "thin", color: { argb: "FFCBDAD5" } },
          bottom: { style: "thin", color: { argb: "FFCBDAD5" } },
          right: { style: "thin", color: { argb: "FFCBDAD5" } }
        };
      });
      currentRowNum++;
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(buffer),
    fileName: `Physician_Checkins_${dateInfo.isoDate}.xlsx`,
    dateInfo,
    arabicWeekday,
    formattedDate,
    totalCheckins,
    departmentsCount
  };
}

// Server-side daily sheet downloadable endpoint with Node.js backend parameters
app.get(["/api/download/daily-sheet", "/download/daily-sheet"], async (req, res) => {
  try {
    const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : undefined;
    const dayParam = typeof req.query.day === "string" ? req.query.day.trim() : undefined;
    const titleParam = typeof req.query.title === "string" ? req.query.title.trim() : undefined;
    const autoReset = req.query.autoReset !== "false";
    const cutoff = typeof req.query.cutoff === "string" ? req.query.cutoff.trim() : "18:30";
    const nextDay = req.query.nextDay === "true" || req.query.afterReset === "true";

    const result = await buildDailySheetWorkbook({
      dateParam,
      dayParam,
      titleParam,
      autoReset,
      cutoff,
      nextDay
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${result.fileName}"`);
    res.send(result.buffer);
  } catch (err: any) {
    console.error("Error generating server daily sheet:", err);
    res.status(500).json({ error: "Failed to generate daily sheet", message: err?.message });
  }
});

// Helper to parse and normalize multiple comma-separated WhatsApp Group IDs
function parseAndNormalizeGroupIds(raw: string): string[] {
  return raw
    .split(",")
    .map(s => s.trim())
    .filter(Boolean)
    .map(id => {
      // Strip everything after first '@' to handle unnormalized inputs or accidental duplicates
      const cleanNum = id.replace(/@.*$/, "").trim();
      return `${cleanNum}@g.us`;
    })
    .filter((id, idx, arr) => arr.indexOf(id) === idx);
}

// Helper to upload a single buffer (JPEG or Excel) to Green-API sendFileByUpload
async function uploadFileToGreenApi(params: {
  url: string;
  chatId: string;
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  caption?: string;
}): Promise<{ success: boolean; idMessage?: string | null; error?: string }> {
  try {
    const formData = new FormData();
    formData.append("chatId", params.chatId);
    formData.append("fileName", params.fileName);
    if (params.caption) {
      formData.append("caption", params.caption);
    }

    const fileBlob = new Blob([new Uint8Array(params.buffer)], {
      type: params.mimeType
    });
    formData.append("file", fileBlob, params.fileName);

    const response = await fetch(params.url, {
      method: "POST",
      body: formData
    });

    const responseData: any = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errorDetails = typeof responseData === "object" ? JSON.stringify(responseData) : String(responseData);
      return { success: false, error: `HTTP ${response.status}: ${errorDetails}` };
    }

    return {
      success: true,
      idMessage: responseData?.idMessage || null
    };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

// Helper function to resolve deduplicated Daily Sheet WhatsApp target groups (Elite Buzz + Doctor Call)
function getDailySheetTargetGroupIds(): {
  eliteBuzzGroups: string[];
  doctorCallGroups: string[];
  allGroups: string[];
} {
  const eliteBuzzGroups = parseAndNormalizeGroupIds(process.env.WHATSAPP_ELITE_BUZZ_GROUP_ID?.trim() || "");
  const doctorCallGroups = parseAndNormalizeGroupIds(process.env.WHATSAPP_DOCTOR_CALL_GROUP_ID?.trim() || "");
  const seen = new Set<string>();
  const allGroups: string[] = [];
  for (const id of [...eliteBuzzGroups, ...doctorCallGroups]) {
    const key = id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      allGroups.push(id);
    }
  }
  return { eliteBuzzGroups, doctorCallGroups, allGroups };
}

// Helper function to dispatch daily roster JPEG (with automatic Excel .xlsx fallback on error) to WhatsApp via Green-API
async function sendDailySheetToWhatsApp(options: { targetDate?: string; customCaption?: string; headerBase64?: string } = {}) {
  const idInstance = process.env.GREEN_API_SENDER_ID_INSTANCE?.trim();
  const apiTokenInstance = process.env.GREEN_API_SENDER_API_TOKEN_INSTANCE?.trim();
  const { allGroups: targetChatIds } = getDailySheetTargetGroupIds();

  if (!idInstance || !apiTokenInstance) {
    throw new Error(
      "WhatsApp sender credentials incomplete. Please set GREEN_API_SENDER_ID_INSTANCE and GREEN_API_SENDER_API_TOKEN_INSTANCE in environment variables."
    );
  }

  if (targetChatIds.length === 0) {
    throw new Error(
      "No valid WhatsApp group IDs found. Please set WHATSAPP_ELITE_BUZZ_GROUP_ID and/or WHATSAPP_DOCTOR_CALL_GROUP_ID in environment variables."
    );
  }

  // Fetch roster data once
  const prepared = await prepareDailySheetData({
    dateParam: options.targetDate,
    headerBase64: options.headerBase64
  });
  await preloadCompiledAssets();

  const warnings: string[] = [];

  // 1. Build JPEG image using consistent native server-side canvas header (isolated so failure can fall back to Excel)
  let jpegResult: { buffer: Buffer; fileName: string; width: number; height: number } | null = null;
  try {
    const { buildDailySheetJpeg } = await import("./src/services/dailySheetImageGenerator.js");
    const groupedRows: Record<string, Array<{
      id: string;
      timestampDisplay: string;
      doctorArabicName: string;
      department: string;
      shiftsDisplay: string;
      mobileNumber: string;
    }>> = {};

    for (const dept of Object.keys(prepared.grouped)) {
      groupedRows[dept] = prepared.grouped[dept].map((c) => ({
        id: c.id,
        timestampDisplay: formatTimestampForDisplay(c.timestamp),
        doctorArabicName: c.doctorArabicName,
        department: c.department,
        shiftsDisplay: Array.isArray(c.shifts) ? c.shifts.join(" + ") : (c.shifts || ""),
        mobileNumber: c.mobileNumber || "N/A"
      }));
    }

    jpegResult = await buildDailySheetJpeg({
      isoDate: prepared.dateInfo.isoDate,
      arabicWeekday: prepared.arabicWeekday,
      englishWeekday: prepared.englishWeekday,
      formattedDate: prepared.formattedDate,
      fullTitle: prepared.fullTitle,
      grouped: groupedRows,
      totalCheckins: prepared.totalCheckins,
      departmentsCount: prepared.departmentsCount,
      headerBgBase64: getHeaderBgBase64(),
      eliteLogoBase64: getEliteLogoBase64()
    });
  } catch (err: any) {
    const msg = `JPEG generation failed (falling back to Excel): ${err?.message || String(err)}`;
    console.warn(`[WhatsApp Daily Sheet] ${msg}`, err);
    warnings.push(msg);
  }

  // Lazy Excel fallback builder (only runs if JPEG generation or upload fails)
  let cachedFallbackExcel: Awaited<ReturnType<typeof buildDailySheetWorkbook>> | null = null;
  const getFallbackExcel = async () => {
    if (!cachedFallbackExcel) {
      cachedFallbackExcel = await buildDailySheetWorkbook(
        { dateParam: options.targetDate, headerBase64: options.headerBase64 },
        prepared
      );
    }
    return cachedFallbackExcel;
  };

  // Clean, focused morning briefing message
  const caption =
    options.customCaption ||
    `📋 كشف الأطباء اليومي\n` +
    `📅 اليوم: ${prepared.arabicWeekday} (${prepared.formattedDate})\n` +
    `👨‍⚕️ إجمالي الأطباء المسجلين: ${prepared.totalCheckins}`;

  const url = `https://api.green-api.com/waInstance${idInstance}/sendFileByUpload/${apiTokenInstance}`;

  const dispatchResults: {
    targetChatId: string;
    success: boolean;
    format: "jpeg" | "excel-fallback" | "none";
    jpegSent: boolean;
    excelSent: boolean;
    idMessage?: string | null;
    error?: string;
  }[] = [];

  for (const targetChatId of targetChatIds) {
    let jpegSent = false;
    let excelSent = false;
    let idMessage: string | null = null;
    let jpegError: string | undefined;

    // Primary path: Send JPEG only
    if (jpegResult) {
      const jpegUpload = await uploadFileToGreenApi({
        url,
        chatId: targetChatId,
        buffer: jpegResult.buffer,
        fileName: jpegResult.fileName,
        mimeType: "image/jpeg",
        caption
      });
      jpegSent = jpegUpload.success;
      idMessage = jpegUpload.idMessage ?? null;
      if (!jpegUpload.success) {
        jpegError = jpegUpload.error;
        const msg = `Failed to send JPEG to group ${targetChatId} (falling back to Excel): ${jpegError}`;
        console.warn(`[WhatsApp Daily Sheet] ${msg}`);
        warnings.push(msg);
      }
    }

    // Fallback path: Send Excel (.xlsx) ONLY if JPEG was not delivered
    let excelError: string | undefined;
    if (!jpegSent) {
      try {
        const excelResult = await getFallbackExcel();
        const excelUpload = await uploadFileToGreenApi({
          url,
          chatId: targetChatId,
          buffer: excelResult.buffer,
          fileName: excelResult.fileName,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          caption
        });
        excelSent = excelUpload.success;
        idMessage = excelUpload.idMessage ?? null;
        if (!excelSent) {
          excelError = excelUpload.error;
          console.error(`Fallback Excel delivery also failed for group ${targetChatId}: ${excelError}`);
        }
      } catch (err: any) {
        excelError = err?.message || String(err);
        console.error(`Fallback Excel generation failed for group ${targetChatId}:`, err);
      }
    }

    dispatchResults.push({
      targetChatId,
      success: jpegSent || excelSent,
      format: jpegSent ? "jpeg" : excelSent ? "excel-fallback" : "none",
      jpegSent,
      excelSent,
      idMessage,
      error: [jpegError ? `JPEG: ${jpegError}` : null, excelError ? `Excel fallback: ${excelError}` : null]
        .filter(Boolean)
        .join(" | ") || undefined
    });
  }

  const anySuccess = dispatchResults.some((r) => r.success);
  if (!anySuccess && dispatchResults.length > 0) {
    throw new Error(`Failed to deliver to any WhatsApp group: ${JSON.stringify(dispatchResults)}`);
  }

  return {
    success: anySuccess,
    isoDate: prepared.dateInfo.isoDate,
    fileName: jpegResult?.fileName || cachedFallbackExcel?.fileName || `Physician_Checkins_${prepared.dateInfo.isoDate}.jpg`,
    jpegFileName: jpegResult?.fileName || null,
    jpegSent: dispatchResults.some((r) => r.jpegSent),
    excelFallbackUsed: dispatchResults.some((r) => r.excelSent),
    targetChatIds,
    totalCheckins: prepared.totalCheckins,
    departmentsCount: prepared.departmentsCount,
    formattedDate: prepared.formattedDate,
    warnings: warnings.length > 0 ? warnings : undefined,
    results: dispatchResults
  };
}

// WhatsApp configuration status check endpoint
app.get(["/api/whatsapp/status", "/whatsapp/status"], async (req, res) => {
  const hasSenderInstanceId = Boolean(process.env.GREEN_API_SENDER_ID_INSTANCE?.trim());
  const hasSenderToken = Boolean(process.env.GREEN_API_SENDER_API_TOKEN_INSTANCE?.trim());
  const { eliteBuzzGroups, doctorCallGroups, allGroups: groups } = getDailySheetTargetGroupIds();
  const isConfigured = hasSenderInstanceId && hasSenderToken && groups.length > 0;
  const lastCronRun = await getLastCronRun(getSupabase());

  res.json({
    configured: isConfigured,
    hasInstanceId: hasSenderInstanceId,
    hasToken: hasSenderToken,
    hasSenderInstanceId,
    hasSenderToken,
    groupsCount: groups.length,
    groups,
    eliteBuzzGroups,
    doctorCallGroups,
    lastCronRun
  });
});

// Endpoint to sync high-res rendered canvas header from client to server cache
app.post(["/api/sheet-header-sync", "/sheet-header-sync"], (req, res) => {
  if (typeof req.body?.headerBase64 === "string" && req.body.headerBase64.length > 100) {
    LATEST_RENDERED_HEADER_BASE64 = req.body.headerBase64;
    return res.json({ success: true, cached: true });
  }
  res.status(400).json({ success: false, error: "Invalid headerBase64 payload" });
});

// Manual UI trigger endpoint: POST /api/whatsapp/send-daily-sheet
app.post(["/api/whatsapp/send-daily-sheet", "/whatsapp/send-daily-sheet"], async (req, res) => {
  const targetDate = typeof req.body?.targetDate === "string" ? req.body.targetDate.trim() : undefined;
  const headerBase64 = typeof req.body?.headerBase64 === "string" ? req.body.headerBase64.trim() : undefined;
  const fallbackSheetDate = getEgyptDateInfo(targetDate).isoDate;
  const supabase = getSupabase();

  try {
    if (headerBase64) {
      LATEST_RENDERED_HEADER_BASE64 = headerBase64;
    }
    const result = await sendDailySheetToWhatsApp({ targetDate, headerBase64 });
    const format: DispatchFormat = result.jpegSent
      ? "jpeg"
      : result.excelFallbackUsed
        ? "excel-fallback"
        : "none";

    await recordDailySheetDispatchLog(supabase, {
      sheet_date: result.isoDate || fallbackSheetDate,
      source: "manual",
      trigger: "manual-ui",
      status: "sent",
      format,
      total_checkins: result.totalCheckins
    });

    res.json({
      success: true,
      message: `Daily sheet successfully delivered to WhatsApp (${result.targetChatIds.length} group${result.targetChatIds.length > 1 ? "s" : ""})`,
      data: result
    });
  } catch (err: any) {
    console.error("Manual WhatsApp daily sheet dispatch failed:", err);
    await recordDailySheetDispatchLog(supabase, {
      sheet_date: fallbackSheetDate,
      source: "manual",
      trigger: "manual-ui",
      status: "failed",
      format: "none",
      error: err?.message || String(err)
    });

    res.status(500).json({
      success: false,
      error: "Failed to send daily sheet to WhatsApp",
      message: err?.message || String(err)
    });
  }
});

// Vercel Cron / Supabase pg_cron automated scheduled endpoint: GET /api/cron/send-daily-sheet
app.get(["/api/cron/send-daily-sheet", "/cron/send-daily-sheet"], async (req, res) => {
  const supabase = getSupabase();
  const force = req.query.force === "true";
  const trigger = resolveCronTrigger(req.headers, req.query.trigger);
  const sheetDate = getEgyptDateInfo().isoDate;

  try {
    // 1. Auth verification (Bearer CRON_SECRET, x-vercel-cron: 1, or vercel-cron/1.0 when secret unset)
    const authResult = verifyDailySheetCronAuth(req.headers, process.env.CRON_SECRET);
    if (!authResult.authorized) {
      console.warn(
        `[DailySheetCron] Unauthorized attempt to invoke /api/cron/send-daily-sheet (reason=${authResult.reason}, trigger=${trigger})`
      );
      return res.status(401).json({
        error: "Unauthorized cron execution",
        reason: authResult.reason
      });
    }

    // 2. Auto-DST guard: ensure 8:00 AM Africa/Cairo year-round (bypassable with ?force=true)
    const timeGuard = evaluateCairoTimeGuard({ force, minHour: 8 });
    if (timeGuard.skip) {
      console.log(
        `[DailySheetCron] Skipping dispatch (reason=${timeGuard.reason}, cairoHour=${timeGuard.cairoHour}, trigger=${trigger})`
      );
      await recordDailySheetDispatchLog(supabase, {
        sheet_date: timeGuard.cairoIsoDate,
        source: "cron",
        trigger,
        status: "skipped",
        format: "none",
        error: timeGuard.reason
      });
      return res.status(200).json({
        success: true,
        skipped: true,
        reason: timeGuard.reason,
        cairoHour: timeGuard.cairoHour,
        sheetDate: timeGuard.cairoIsoDate,
        trigger
      });
    }

    // 3. Same-day idempotency guard (never blocks ?force=true or manual UI sends)
    if (!force) {
      const idempotency = await hasCronAlreadySentToday(supabase, sheetDate);
      if (idempotency.alreadySent) {
        console.log(
          `[DailySheetCron] Skipping duplicate cron send for ${sheetDate} (trigger=${trigger}, previousId=${idempotency.existingLog?.id})`
        );
        return res.status(200).json({
          success: true,
          skipped: true,
          reason: "already_sent_today",
          sheetDate,
          trigger,
          existingLog: idempotency.existingLog
        });
      }
    }

    console.log(
      `[DailySheetCron] Triggering automated daily sheet dispatch at ${new Date().toISOString()} (trigger=${trigger}, force=${force}, sheetDate=${sheetDate})...`
    );
    const result = await sendDailySheetToWhatsApp();
    const format: DispatchFormat = result.jpegSent
      ? "jpeg"
      : result.excelFallbackUsed
        ? "excel-fallback"
        : "none";

    await recordDailySheetDispatchLog(supabase, {
      sheet_date: result.isoDate || sheetDate,
      source: "cron",
      trigger,
      status: "sent",
      format,
      total_checkins: result.totalCheckins
    });

    console.log("[DailySheetCron] Daily sheet sent successfully:", result);

    res.json({
      success: true,
      invokedAt: new Date().toISOString(),
      trigger,
      sheetDate: result.isoDate || sheetDate,
      format,
      result
    });
  } catch (err: any) {
    console.error("[DailySheetCron] Automated daily sheet dispatch failed:", err);
    await recordDailySheetDispatchLog(supabase, {
      sheet_date: sheetDate,
      source: "cron",
      trigger,
      status: "failed",
      format: "none",
      error: err?.message || String(err)
    });

    res.status(500).json({
      success: false,
      error: "Automated daily sheet dispatch failed",
      message: err?.message || String(err)
    });
  }
});

// Muslim Prayer-Time WhatsApp Notifications (Alexandria, Egypt)
app.use(["/api/prayer", "/prayer"], prayerRouter);

// Called by Supabase only while a gateway alert is overdue. Needs no secret: it can only send what the database says is due.
app.post(["/api/cron/gateway-backup", "/cron/gateway-backup"], async (_req, res) => {
  try {
    res.json(await runGatewayBackup());
  } catch (err: any) {
    console.error("[Gateway] Backup run failed:", err?.message || err);
    res.status(500).json({ error: "Backup run failed" });
  }
});

// Telegram Bot Doctor Call Dispatcher
app.use(
  ["/api/telegram", "/telegram"],
  createTelegramRouter(async (callDate?: string) => getMonthlyCheckinsForDate(callDate))
);

// =========================================================================
// WHATSAPP DOCTOR CALL AUTOMATION & DISPATCH WEBHOOK
// =========================================================================

/**
 * Retrieves attending physicians matching the exact calendar/duty date from the
 * 30-day cumulative monthly sheet (monthly_checkins), rather than the daily sheet.
 * Includes 8:00 AM hospital duty day cutoff matching, local Cairo calendar matching, and checkin date.
 */
async function getMonthlyCheckinsForDate(targetDateStr?: string): Promise<CheckIn[]> {
  // Ensure Supabase custom_doctors, custom_doctor_phones, and deleted_doctors are synced into memory
  // before enriching check-ins (uses 5-minute TTL cache on warm instances).
  await loadEnrichedDoctorsDatabase();

  const defaultDutyDate = getHospitalDutyDate(new Date());
  let dateToMatch = defaultDutyDate;
  if (targetDateStr) {
    const trimmed = targetDateStr.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      dateToMatch = trimmed;
    } else {
      dateToMatch = resolveHospitalDutyDate(trimmed, new Date());
    }
  }

  let matched: CheckIn[] = [];
  const now = Date.now();
  const isMonthlyCacheWarm = Boolean(monthlyCheckinsCache && (now - lastMonthlyFetchTime < MONTHLY_CACHE_TTL));

  if (isMonthlyCacheWarm && monthlyCheckinsCache) {
    console.log(`[DoctorCall Roster] Using warm in-memory monthly cache for duty date "${dateToMatch}"`);
    matched = monthlyCheckinsCache.filter(c => {
      const directDate = (c as any).checkinDate || (c as any).checkin_date || (c as any).date;
      const sheetDate = directDate || getEgyptDateStr(c.timestamp);
      return sheetDate === dateToMatch;
    });
  } else {
    const supabase = getSupabase();
    if (supabase) {
      try {
        // Query ONLY the target date instead of all 938+ rows
        const { data, error } = await supabase
          .from("monthly_checkins")
          .select(CHECKIN_SLIM_COLUMNS)
          .eq("checkin_date", dateToMatch)
          .order("checkin_timestamp", { ascending: false });

        if (!error && Array.isArray(data) && data.length > 0) {
          console.log(`[DoctorCall Roster] Narrow Supabase query returned ${data.length} row(s) for duty date "${dateToMatch}"`);
          matched = data
            .map((row: any) => ({
              id: String(row.doctor_id || "").replace(/^(emp\.|emp)/i, ""),
              doctorName: row.doctor_name,
              doctorArabicName: row.doctor_arabic_name || row.doctor_name,
              department: row.department,
              shifts: Array.isArray(row.shifts) ? row.shifts : [],
              timestamp: row.checkin_timestamp,
              checkinDate: row.checkin_date || undefined,
              mobileNumber: row.mobile_number || "",
            }))
            .filter(c => {
              const sheetDate = (c as any).checkinDate || getEgyptDateStr(c.timestamp);
              return sheetDate === dateToMatch && c.id.toLowerCase().trim() !== "emp";
            });
        }
      } catch (err: any) {
        console.warn("[DoctorCall Roster] Narrow date query failed, falling back to full monthly read:", err.message);
      }
    }

    // Fallback to full readMonthlyCheckIns if narrow query found 0 rows (e.g. legacy rows where checkin_date differed from getEgyptDateStr) or Supabase wasn't used
    if (matched.length === 0) {
      const monthlyList = await readMonthlyCheckIns();
      console.log(`[DoctorCall Roster] Querying monthly sheet for exact duty date "${dateToMatch}" (total monthly records: ${monthlyList.length})`);
      matched = monthlyList.filter(c => {
        const directDate = (c as any).checkinDate || (c as any).checkin_date || (c as any).date;
        const sheetDate = directDate || getEgyptDateStr(c.timestamp);
        return sheetDate === dateToMatch;
      });
    }
  }

  // Deduplicate by normalized doctor ID/name to return unique attending physicians for this day
  // (monthlyList is ordered newest-first, so keep the first/latest entry for that sheet date)
  const docMap = new Map<string, CheckIn>();
  for (const c of matched) {
    const enriched = enrichCheckIn(c);
    const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
    if (!docMap.has(key)) {
      docMap.set(key, enriched);
    }
  }

  // Fallback: If no records match on monthly sheet for this date, also check daily checkins matching this exact sheet date
  if (docMap.size === 0) {
    try {
      const dailyList = await readCheckIns();
      const dailyMatched = dailyList.filter(c => {
        const directDate = (c as any).checkinDate || (c as any).checkin_date || (c as any).date;
        const sheetDate = directDate || getEgyptDateStr(c.timestamp);
        return sheetDate === dateToMatch;
      });
      for (const c of dailyMatched) {
        const enriched = enrichCheckIn(c);
        const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
        if (!docMap.has(key)) {
          docMap.set(key, enriched);
        }
      }
    } catch (err: any) {
      console.warn("[DoctorCall Roster] Daily checkins fallback error:", err.message);
    }
  }

  const result = Array.from(docMap.values());
  console.log(`[DoctorCall Roster] Found ${result.length} physician(s) on monthly sheet for date "${dateToMatch}"`);
  return result;
}

// 1. Green-API Webhook Ingestion endpoint
app.all(["/api/whatsapp/webhook", "/api/whatsapp/webhook/", "/whatsapp/webhook", "/whatsapp/webhook/"], async (req, res) => {
  // Support GET / HEAD / OPTIONS for endpoint verification and ping checks
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return res.status(200).json({
      status: "ready",
      service: "doctor-call-webhook",
      endpoint: req.originalUrl,
      timestamp: new Date().toISOString()
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ status: "method_not_allowed", method: req.method });
  }

  const startMs = Date.now();
  console.log(`[DoctorCall Webhook] Incoming POST to ${req.originalUrl}`);
  console.log(`[DoctorCall Webhook] Payload type: ${req.body?.typeWebhook || req.body?.typeMessage || req.body?.type || "unknown"}, senderChatId: ${req.body?.senderData?.chatId || req.body?.chatId || req.body?.senderId || "unknown"}`);

  try {
    // CRITICAL SERVERLESS LIFECYCLE RULE (Node.js best practices):
    // Await the entire processing pipeline BEFORE sending HTTP 200 to prevent Vercel Lambda
    // from freezing/terminating the async execution environment prematurely!
    const result = await processDoctorCallWebhook({
      rawBody: req.body,
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      }
    });

    const elapsed = Date.now() - startMs;
    if (result.handled) {
      console.log(`[DoctorCall Webhook] ✅ Handled call ${result.callRecord?.id} with status "${result.callRecord?.status}" in ${elapsed}ms`);
    } else {
      console.log(`[DoctorCall Webhook] ℹ️ Skipped webhook in ${elapsed}ms: ${result.reason}`);
    }

    res.status(200).json({ status: "received", ...result });
  } catch (err: any) {
    console.error("[DoctorCall Webhook] ❌ Fatal error processing incoming call:", err);
    res.status(500).json({ status: "error", error: err?.message || String(err) });
  }
});

// 2. Fetch Doctor Calls List (with date, department, status, and search filters)
app.get(["/api/doctor-calls", "/doctor-calls"], async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  try {
    const date = typeof req.query.date === "string" ? req.query.date : undefined;
    const department = typeof req.query.department === "string" ? req.query.department : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const search = typeof req.query.search === "string" ? req.query.search : undefined;

    const records = await getDoctorCallRecords({ date, department, status, search });
    res.json({ success: true, count: records.length, data: records });
  } catch (err: any) {
    console.error("Error retrieving doctor calls:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 3. Manual Re-dispatch Doctor Call from Admin Panel
app.post(["/api/doctor-calls/:id/redispatch", "/doctor-calls/:id/redispatch"], async (req, res) => {
  try {
    const callId = req.params.id;
    const result = await reDispatchDoctorCall({
      callId,
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      }
    });
    res.json(result);
  } catch (err: any) {
    console.error(`Error re-dispatching call ${req.params.id}:`, err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 4. Check Green-API Connection Status & Configuration
app.get(["/api/doctor-calls/status", "/doctor-calls/status"], async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  try {
    const status = await checkWhatsAppAutomationStatus();
    res.json({ success: true, status });
  } catch (err: any) {
    console.error("Error checking doctor calls status:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 5. Toggle Automation Pause / Resume
app.post(["/api/doctor-calls/toggle-pause", "/doctor-calls/toggle-pause"], async (req, res) => {
  try {
    const currentState = isAutomationPaused();
    const newState = setAutomationPaused(!currentState);
    res.json({
      success: true,
      isPaused: newState,
      message: newState ? "Automation has been PAUSED." : "Automation has been RESUMED and is ACTIVE."
    });
  } catch (err: any) {
    console.error("Error toggling automation pause:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 6. Send Test WhatsApp Alert to Target Group
app.post(["/api/doctor-calls/test-message", "/doctor-calls/test-message"], async (req, res) => {
  try {
    const result = await sendTestDoctorCallAlert();
    res.json(result);
  } catch (err: any) {
    console.error("Error sending test message:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 7. Auto-configure Green-API Webhook URL directly from Admin Panel
app.post(["/api/doctor-calls/set-webhook-url", "/doctor-calls/set-webhook-url"], async (req, res) => {
  try {
    const webhookUrl = req.body?.webhookUrl;
    if (!webhookUrl || typeof webhookUrl !== "string") {
      return res.status(400).json({ success: false, message: "webhookUrl is required" });
    }
    const result = await setGreenApiWebhookUrl(webhookUrl);
    res.json(result);
  } catch (err: any) {
    console.error("Error setting Green-API webhook URL:", err);
    res.status(500).json({ success: false, message: err?.message || String(err) });
  }
});

// 8. Simulate Incoming Call Pipeline (End-to-End Diagnostic Tool)
app.post(["/api/doctor-calls/simulate-call", "/doctor-calls/simulate-call"], async (req, res) => {
  try {
    const defaultText =
      `Type: Request\n\n` +
      `Category: DoctorCall\n\n` +
      `Group: جراحة المخ و الاعصاب\n\n` +
      `By: Nurse Test Simulation\n\n` +
      `Date: ${new Date().toLocaleString("en-US", { timeZone: "Africa/Cairo" })}\n\n` +
      `Location: Elite 3rd Floor - Elite\n\n` +
      `Sub.Location: Room 325\n\n` +
      `Patient Barcode: 0000999999\n` +
      `Patient Name: مريض محاكاة تجريبي\n` +
      `Admitting Phys: Dr. Consultant\n` +
      `Bed: Bed 325\n\n` +
      `لمناظرة الحالة بصورة عاجلة`;

    const rawText = (req.body?.message && typeof req.body.message === "string") ? req.body.message : defaultText;

    const sourceGroup = process.env.WHATSAPP_CALLS_SOURCE_GROUP_ID?.split(",")[0]?.trim() || "simulated_group@g.us";

    const simulatedPayload = {
      typeWebhook: "incomingMessageReceived",
      idMessage: `sim_${Date.now()}`,
      senderData: {
        chatId: sourceGroup,
        chatName: "Ward Calls",
        sender: "201000000000@c.us",
        senderName: "Head Nurse"
      },
      messageData: {
        typeMessage: "textMessage",
        textMessageData: {
          textMessage: rawText
        }
      }
    };

    const result = await processDoctorCallWebhook({
      rawBody: simulatedPayload,
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      }
    });

    res.json({ success: true, result });
  } catch (err: any) {
    console.error("Error simulating doctor call:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 9. Fetch Live Webhook & Dispatch Audit Logs (for real-time ingestion observability)
app.get(["/api/doctor-calls/audit-logs", "/doctor-calls/audit-logs"], async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  try {
    const logs = getRecentWebhookAuditLogs();
    res.json({ success: true, count: logs.length, data: logs });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 10. Manual / Background Green-API Notification Poller (Failsafe for when webhooks are blocked)
// Supports ?mode=fast (used by Supabase pg_cron 2-min failsafe) for low-latency incoming-only journal check with zero sleep
app.all(["/api/doctor-calls/poll", "/doctor-calls/poll"], async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  try {
    const isFastMode =
      req.query.mode === "fast" ||
      req.headers["x-vercel-cron"] === "1";

    const pollResult = await pollGreenApiNotifications({
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      },
      maxCount: isFastMode ? 3 : 10,
      skipQueueDrain: isFastMode,
      journalMinutes: isFastMode ? 15 : 120,
      incomingOnly: isFastMode
    });
    res.json({ success: true, mode: isFastMode ? "fast" : "full", ...pollResult });
  } catch (err: any) {
    console.error("Error polling Green-API notifications:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 11. Preview Custom Doctor Call (fetches doctors matching specialty from monthly sheet & formats message)
app.post(["/api/doctor-calls/preview", "/doctor-calls/preview"], async (req, res) => {
  try {
    const payload = req.body || {};
    const result = await previewCustomDoctorCall({
      payload,
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      }
    });
    res.json(result);
  } catch (err: any) {
    console.error("Error previewing custom doctor call:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 12. Send Custom Doctor Call (confirms and dispatches to WhatsApp group & logs record)
app.post(["/api/doctor-calls/send-custom", "/doctor-calls/send-custom"], async (req, res) => {
  try {
    const payload = req.body || {};
    const result = await sendCustomDoctorCall({
      payload,
      getActiveCheckins: async (callDate?: string) => {
        return getMonthlyCheckinsForDate(callDate);
      }
    });
    res.json(result);
  } catch (err: any) {
    console.error("Error sending custom doctor call:", err);
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// Helper for formatting timestamp in server
function formatTimestampForDisplay(timestampStr: string): string {
  try {
    const d = new Date(timestampStr);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const year = String(d.getFullYear()).slice(-2);
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    return `${month}/${day}/${year} ${hours}:${minutes}`;
  } catch {
    return timestampStr;
  }
}

// Server-side monthly sheet downloadable endpoint with Node.js backend parameters
app.get(["/api/download/monthly-sheet", "/download/monthly-sheet"], async (req, res) => {
  try {
    const rawMonthly = await readMonthlyCheckIns();
    const rawDaily = await readCheckIns();
    const mergedMap = new Map<string, CheckIn>();
    rawMonthly.forEach(c => {
      const enriched = enrichCheckIn(c);
      const dateStr = getEgyptDateStr(enriched.timestamp);
      mergedMap.set(`${enriched.id.toLowerCase()}_${dateStr}`, enriched);
    });
    rawDaily.forEach(c => {
      const enriched = enrichCheckIn(c);
      const dateStr = getEgyptDateStr(enriched.timestamp);
      mergedMap.set(`${enriched.id.toLowerCase()}_${dateStr}`, enriched);
    });
    const monthlyData = Array.from(mergedMap.values());
    const titleParam = typeof req.query.title === "string" ? req.query.title.trim() : "الأطباء المتواجدين عن يوم";
    await preloadCompiledAssets();
  const ExcelJS = await getExcelJS();
  const workbook = new ExcelJS.Workbook();
    const headerImgB64 = getHeaderBgBase64();

    if (monthlyData.length === 0) {
      const d = new Date();
      const dateInfo = getEgyptDateInfo(d);
      const sheetName = `${dateInfo.englishWeekday} ${dateInfo.isoDate}`;
      const worksheet = workbook.addWorksheet(sheetName, { views: [{ showGridLines: true }] });
      worksheet.columns = [
        { key: "id", width: 18 },
        { key: "timestamp", width: 22 },
        { key: "arabicName", width: 35 },
        { key: "speciality", width: 25 },
        { key: "shift", width: 22 },
        { key: "mobileNumber", width: 22 }
      ];
      for (let r = 1; r <= 5; r++) worksheet.getRow(r).height = 25;
      worksheet.mergeCells(2, 1, 4, 6);
      const titleCell = worksheet.getCell("A2");
      titleCell.value = `${titleParam} ${dateInfo.arabicWeekday} ${dateInfo.formattedDate}`;
      titleCell.font = { name: "Segoe UI", size: 16, bold: true, color: { argb: "FF063B30" } };
      titleCell.alignment = { horizontal: "center", vertical: "middle" };
      if (headerImgB64) {
        const imgId = workbook.addImage({ base64: headerImgB64, extension: "png" });
        worksheet.addImage(imgId, "A1:F5");
      }
      worksheet.getRow(6).height = 10;
      const headerRow = worksheet.getRow(7);
      headerRow.height = 32;
      headerRow.values = ["ID", "Timestamp", "Arabic name", "Speciality", "shift", "Phone Number"];
      headerRow.eachCell((cell) => {
        cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: true, size: 11 };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6EE7B7" } };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        cell.border = {
          top: { style: "thin", color: { argb: "FF34D399" } },
          left: { style: "thin", color: { argb: "FF34D399" } },
          bottom: { style: "thin", color: { argb: "FF34D399" } },
          right: { style: "thin", color: { argb: "FF34D399" } }
        };
      });
    } else {
      // Group by date with 7 PM transition rule
      const groupedByDate: { [key: string]: CheckIn[] } = {};
      const dateMetaMap: { [key: string]: { date: Date; sheetName: string } } = {};
      monthlyData.forEach((c) => {
        const d = new Date(c.timestamp);
        const hourStr = d.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
        const hour = parseInt(hourStr, 10) || 0;
        const targetDate = new Date(d);
        if (hour >= 19) targetDate.setDate(targetDate.getDate() + 1);
        const meta = getEgyptDateInfo(targetDate);
        const sheetName = `${meta.englishWeekday} ${meta.isoDate}`;
        if (!groupedByDate[sheetName]) {
          groupedByDate[sheetName] = [];
          dateMetaMap[sheetName] = { date: targetDate, sheetName };
        }
        groupedByDate[sheetName].push(c);
      });

      const sortedSheetNames = Object.keys(groupedByDate).sort((a, b) => {
        return (dateMetaMap[a]?.date.getTime() || 0) - (dateMetaMap[b]?.date.getTime() || 0);
      });

      sortedSheetNames.forEach((sheetName) => {
        const dayCheckins = groupedByDate[sheetName];
        const tabDateMeta = dateMetaMap[sheetName] ? getEgyptDateInfo(dateMetaMap[sheetName].date) : getEgyptDateInfo();
        const tabTitle = `${titleParam} ${tabDateMeta.arabicWeekday} ${tabDateMeta.formattedDate}`;

        const worksheet = workbook.addWorksheet(sheetName, { views: [{ showGridLines: true }] });
        worksheet.columns = [
          { key: "id", width: 18 },
          { key: "timestamp", width: 22 },
          { key: "arabicName", width: 35 },
          { key: "speciality", width: 25 },
          { key: "shift", width: 22 },
          { key: "mobileNumber", width: 22 }
        ];

        for (let r = 1; r <= 5; r++) worksheet.getRow(r).height = 25;
        worksheet.mergeCells(2, 1, 4, 6);
        const titleCell = worksheet.getCell("A2");
        titleCell.value = tabTitle;
        titleCell.font = { name: "Segoe UI", size: 16, bold: true, color: { argb: "FF063B30" } };
        titleCell.alignment = { horizontal: "center", vertical: "middle" };

        if (headerImgB64) {
          const imgId = workbook.addImage({ base64: headerImgB64, extension: "png" });
          worksheet.addImage(imgId, "A1:F5");
        }

        worksheet.getRow(6).height = 10;
        const headerRow = worksheet.getRow(7);
        headerRow.height = 32;
        headerRow.values = ["ID", "Timestamp", "Arabic name", "Speciality", "shift", "Phone Number"];
        headerRow.eachCell((cell) => {
          cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: true, size: 11 };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF6EE7B7" } };
          cell.alignment = { horizontal: "center", vertical: "middle" };
          cell.border = {
            top: { style: "thin", color: { argb: "FF34D399" } },
            left: { style: "thin", color: { argb: "FF34D399" } },
            bottom: { style: "thin", color: { argb: "FF34D399" } },
            right: { style: "thin", color: { argb: "FF34D399" } }
          };
        });

        const grouped: { [key: string]: CheckIn[] } = {};
        dayCheckins.forEach((c) => {
          if (!grouped[c.department]) grouped[c.department] = [];
          grouped[c.department].push(c);
        });

        let currentRowNum = 8;
        Object.keys(grouped).forEach((dept) => {
          const sepRow = worksheet.getRow(currentRowNum);
          sepRow.height = 26;
          worksheet.mergeCells(currentRowNum, 1, currentRowNum, 6);
          sepRow.getCell(1).value = `■ ${dept} ■`;
          sepRow.eachCell((cell) => {
            cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: true, size: 11 };
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA7F3D0" } };
            cell.alignment = { horizontal: "center", vertical: "middle" };
            cell.border = {
              top: { style: "thin", color: { argb: "FF6EE7B7" } },
              left: { style: "thin", color: { argb: "FF6EE7B7" } },
              bottom: { style: "thin", color: { argb: "FF6EE7B7" } },
              right: { style: "thin", color: { argb: "FF6EE7B7" } }
            };
          });
          currentRowNum++;

          grouped[dept].forEach((c, idx) => {
            const row = worksheet.getRow(currentRowNum);
            row.height = 22;
            row.values = [
              c.id,
              formatTimestampForDisplay(c.timestamp),
              c.doctorArabicName,
              c.department,
              Array.isArray(c.shifts) ? c.shifts.join(" + ") : (c.shifts || ""),
              c.mobileNumber || "N/A"
            ];
            const isEven = idx % 2 === 0;
            const rowBgColor = isEven ? "FFFFFFFF" : "FFF0FDF9";
            row.eachCell((cell, colNumber) => {
              cell.font = { name: "Segoe UI", color: { argb: "FF063B30" }, bold: colNumber !== 2, size: 10 };
              cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: rowBgColor } };
              cell.alignment = { horizontal: "center", vertical: "middle" };
              cell.border = {
                top: { style: "thin", color: { argb: "FFCBDAD5" } },
                left: { style: "thin", color: { argb: "FFCBDAD5" } },
                bottom: { style: "thin", color: { argb: "FFCBDAD5" } },
                right: { style: "thin", color: { argb: "FFCBDAD5" } }
              };
            });
            currentRowNum++;
          });
        });
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    const todayInfo = getEgyptDateInfo();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="Monthly_Cumulative_Roster_${todayInfo.isoDate}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err: any) {
    console.error("Error generating server monthly sheet:", err);
    res.status(500).json({ error: "Failed to generate monthly sheet", message: err?.message });
  }
});

app.get(["/api/doctors", "/doctors"], async (req, res) => {
  ensureBaseDoctorsInitialized();
  const isForceRefresh = req.query.refresh === "true";
  if (isForceRefresh) {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  } else {
    // Allow Vercel Edge CDN to cache the ~1,900-doctor directory for 5 minutes (bypassed via ?refresh=true after admin edits)
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=600");
  }
  if (isForceRefresh || NORMALIZED_DOCTORS_DATABASE.length === 0 || lastDoctorsRefreshTime === 0) {
    try {
      await loadEnrichedDoctorsDatabase(isForceRefresh);
    } catch (err) {
      console.error("Error refreshing doctors database on GET:", err);
    }
  }
  const enriched = NORMALIZED_DOCTORS_DATABASE.map(doc => {
    const idKey = normalizeId(doc.id);
    const nameKey = normalizeName(doc.name);
    const mobileNumber = doc.mobileNumber || mobileNumbersByCodeMap.get(idKey) || mobileNumbersByNameMap.get(nameKey) || "";
    return { ...doc, mobileNumber };
  });
  res.json(enriched);
});

// Search doctors by English name, Arabic name, or ID
app.get("/api/doctors/search", (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  const query = String(req.query.q || "").trim();
  if (!query) {
    return res.json([]);
  }

  const results = searchDoctors(query, 20);
  res.json(results);
});

// Get a single doctor by ID, English name, or Arabic name fallback
app.get(["/api/doctors/:id", "/doctors/:id"], (req, res) => {
  ensureBaseDoctorsInitialized();
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  const { id } = req.params;
  const lookupId = id.trim();
  const normLook = normalizeId(lookupId);
  const normName = normalizeName(lookupId);
  const normAra = normalizeArabic(lookupId);
  
  // 1. O(1) exact ID lookup
  let doctor = DOCTORS_BY_ID_MAP.get(normLook) || DOCTORS_BY_ID_MAP.get(lookupId.toLowerCase());

  // 2. O(1) exact Name / Arabic lookup
  if (!doctor && normName) {
    doctor = DOCTORS_BY_NAME_MAP.get(normName);
  }
  if (!doctor && normAra) {
    doctor = DOCTORS_BY_NAME_MAP.get(normAra);
  }

  // 3. Fallback to ranked search
  if (!doctor) {
    const searchResults = searchDoctors(lookupId, 1);
    if (searchResults.length > 0) {
      doctor = searchResults[0];
    }
  }

  if (doctor && doctor.isActive !== false && normalizeSpecialty(doctor.department || "").active && !isDoctorDeleted(doctor.id, doctor.name, doctor.arabicName)) {
    const idKey = normalizeId(doctor.id);
    const nameKey = normalizeName(doctor.name);
    const mobileNumber = doctor.mobileNumber || mobileNumbersByCodeMap.get(idKey) || mobileNumbersByNameMap.get(nameKey) || "";
    res.json({ 
      found: true, 
      doctor: {
        ...doctor,
        mobileNumber
      } 
    });
  } else {
    res.json({ found: false });
  }
});

// Get current check-ins
app.get(["/api/checkins", "/checkins"], async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    const dateQuery = typeof req.query.date === "string" ? req.query.date.trim() : "";
    if (dateQuery) {
      const dateList = await getCheckInsForSheetDate(dateQuery);
      return res.json(dateList);
    }

    const list = await getEffectiveTodayCheckIns();
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: "Failed to read check-ins." });
  }
});

// Get scheduled check-ins across a rolling date window (used by Weekly Doctors Roster Planner)
app.get(["/api/checkins/week", "/checkins/week"], async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    const activeTodayDate = getEgyptDateInfo().isoDate;
    const startParam = typeof req.query.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.start.trim())
      ? req.query.start.trim()
      : activeTodayDate;
    const rawDays = parseInt(String(req.query.days || "7"), 10);
    const daysCount = Number.isFinite(rawDays) ? Math.min(Math.max(rawDays, 1), 14) : 7;
    const department = typeof req.query.department === "string" ? req.query.department.trim() : undefined;
    const doctorId = typeof req.query.doctorId === "string" ? req.query.doctorId.trim() : undefined;

    const [yStr, mStr, dStr] = startParam.split("-");
    const baseUtc = Date.UTC(parseInt(yStr, 10), parseInt(mStr, 10) - 1, parseInt(dStr, 10));
    const dateList: string[] = [];
    for (let i = 0; i < daysCount; i++) {
      const dt = new Date(baseUtc + i * 24 * 60 * 60 * 1000);
      const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
      dateList.push(iso);
    }

    const items = await getCheckInsForDateRange(dateList, { department, doctorId });
    res.json({
      activeTodayDate,
      startDate: startParam,
      dates: dateList,
      checkins: items,
    });
  } catch (err: any) {
    console.error("Error in GET /api/checkins/week:", err);
    res.status(500).json({ error: err?.message || "Failed to load weekly roster." });
  }
});

// Batch save weekly doctors roster (multi-doctor, multi-day upserts + optional deletions)
app.post(["/api/checkins/weekly", "/checkins/weekly"], async (req, res) => {
  const rawEntries = Array.isArray(req.body?.entries) ? req.body.entries : [];
  const rawDeletions = Array.isArray(req.body?.deletions) ? req.body.deletions : [];

  if (rawEntries.length === 0 && rawDeletions.length === 0) {
    return res.status(400).json({ error: "Please add at least one shift assignment or change before saving." });
  }
  if (rawEntries.length + rawDeletions.length > 250) {
    return res.status(400).json({ error: "Maximum 250 schedule changes per batch request." });
  }

  const validShifts = ["Morning shift", "Long shift", "Evening shift", "Night shift", "24 shift"];
  const validatedEntries: Array<{
    id: string;
    doctorName: string;
    doctorArabicName: string;
    department: string;
    shifts: string[];
    mobileNumber: string;
    date: string;
    timestamp: string;
  }> = [];

  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || !item.id || !item.doctorName || !item.department) {
      return res.status(400).json({ error: `Entry #${i + 1} is missing required doctor fields.` });
    }
    const targetDate = typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date.trim())
      ? item.date.trim()
      : "";
    if (!targetDate) {
      return res.status(400).json({ error: `Entry #${i + 1} has an invalid date (expected YYYY-MM-DD).` });
    }
    if (!Array.isArray(item.shifts) || item.shifts.length === 0) {
      return res.status(400).json({ error: `Entry #${i + 1} must select at least one shift.` });
    }
    let finalShifts = [...item.shifts];
    if (
      finalShifts.length === 3 &&
      finalShifts.includes("Morning shift") &&
      finalShifts.includes("Evening shift") &&
      finalShifts.includes("Night shift")
    ) {
      finalShifts = ["24 shift"];
    }
    const invalidShifts = finalShifts.filter((s: string) => !validShifts.includes(s));
    if (invalidShifts.length > 0) {
      return res.status(400).json({ error: `Invalid shift selected: ${invalidShifts.join(", ")}` });
    }

    ensureBaseDoctorsInitialized();
    const cleanId = String(item.id).trim().replace(/^(emp\.|emp)/i, "");
    const idKey = normalizeId(cleanId);
    const nameKey = normalizeName(String(item.doctorName));
    const docInDb = DOCTORS_BY_ID_MAP.get(idKey) || DOCTORS_BY_NAME_MAP.get(nameKey);
    const hasArabic = (s?: string) => Boolean(s && /[\u0600-\u06FF]/.test(s));
    let resolvedArabic = String(item.doctorArabicName || "").trim();
    if (docInDb?.arabicName && hasArabic(docInDb.arabicName) && !hasArabic(resolvedArabic)) {
      resolvedArabic = docInDb.arabicName;
    }
    const resolvedMobile =
      (item.mobileNumber ? String(item.mobileNumber).trim() : "") ||
      docInDb?.mobileNumber ||
      mobileNumbersByCodeMap.get(idKey) ||
      mobileNumbersByNameMap.get(nameKey) ||
      "";

    validatedEntries.push({
      id: cleanId,
      doctorName: (docInDb?.name || String(item.doctorName)).trim(),
      doctorArabicName: resolvedArabic || (docInDb?.arabicName || String(item.doctorName)).trim(),
      department: normalizeDepartment(String(item.department)),
      shifts: finalShifts,
      mobileNumber: resolvedMobile,
      date: targetDate,
      timestamp: buildTimestampForSheetDate(targetDate),
    });
  }

  try {
    const activeSheetDate = getEgyptDateInfo().isoDate;
    const affectedDatesSet = new Set<string>();
    let syncedToTodayCount = 0;

    // 1. Apply deletions first
    let deletedCount = 0;
    for (const del of rawDeletions) {
      if (!del || !del.id || !del.date || !/^\d{4}-\d{2}-\d{2}$/.test(String(del.date).trim())) continue;
      const dDate = String(del.date).trim();
      const removed = await deleteCheckInForDate(String(del.id).trim(), dDate);
      if (removed) {
        deletedCount++;
        affectedDatesSet.add(dDate);
      }
    }

    // 2. Batch upsert to Supabase (monthly_checkins, legacy weekly_checkins, and today's checkins)
    const supabase = getSupabase();
    if (supabase && validatedEntries.length > 0) {
      const monthlyPayloads = validatedEntries.map((e) => ({
        doctor_id: e.id,
        doctor_name: e.doctorName,
        doctor_arabic_name: e.doctorArabicName,
        department: e.department,
        shifts: e.shifts,
        mobile_number: e.mobileNumber || "",
        checkin_timestamp: e.timestamp,
        checkin_date: e.date,
      }));

      try {
        const { error: upsertErr } = await supabase
          .from("monthly_checkins")
          .upsert(monthlyPayloads, { onConflict: "doctor_id,checkin_date" });
        if (upsertErr) {
          for (const p of monthlyPayloads) {
            await supabase.from("monthly_checkins").delete().eq("doctor_id", p.doctor_id).eq("checkin_date", p.checkin_date);
            await supabase.from("monthly_checkins").insert(p);
          }
        }
        try {
          await supabase.from("weekly_checkins").upsert(monthlyPayloads, { onConflict: "doctor_id,checkin_date" });
        } catch {}

        const todayPayloads = monthlyPayloads.filter((p) => p.checkin_date === activeSheetDate);
        if (todayPayloads.length > 0) {
          const { error: dailyErr } = await supabase
            .from("checkins")
            .upsert(todayPayloads, { onConflict: "doctor_id" });
          if (dailyErr) {
            for (const p of todayPayloads) {
              await supabase.from("checkins").delete().eq("doctor_id", p.doctor_id);
              await supabase.from("checkins").insert(p);
            }
          }
        }
      } catch (err) {
        console.error("[Supabase] POST /api/checkins/weekly batch upsert failed:", err);
      }
    }

    // 3. Single-pass local JSON update (monthly_checkins.json, weekly_checkins.json, checkins.json)
    if (validatedEntries.length > 0) {
      const localMonthly = readMonthlyCheckInsLocal();
      const monthlyMap = new Map<string, CheckIn>();
      for (const c of localMonthly) {
        if (!c || !c.id) continue;
        const key = `${normalizeId(c.id)}_${getEgyptDateStr(c.timestamp)}`;
        monthlyMap.set(key, c);
      }
      for (const e of validatedEntries) {
        const key = `${normalizeId(e.id)}_${e.date}`;
        monthlyMap.set(key, {
          id: e.id,
          doctorName: e.doctorName,
          doctorArabicName: e.doctorArabicName,
          department: e.department,
          shifts: e.shifts,
          timestamp: e.timestamp,
          mobileNumber: e.mobileNumber,
        });
        affectedDatesSet.add(e.date);
      }
      const prunedMonthly = await pruneMonthlyCheckInsTo30Days(Array.from(monthlyMap.values()));
      writeMonthlyCheckInsLocal(prunedMonthly);

      const todayEntries = validatedEntries.filter((e) => e.date === activeSheetDate);
      if (todayEntries.length > 0) {
        syncedToTodayCount = todayEntries.length;
        const localDaily = readCheckInsLocal();
        const dailyMap = new Map<string, CheckIn>();
        for (const c of localDaily) {
          if (!c || !c.id) continue;
          dailyMap.set(normalizeId(c.id), c);
        }
        for (const e of todayEntries) {
          dailyMap.set(normalizeId(e.id), {
            id: e.id,
            doctorName: e.doctorName,
            doctorArabicName: e.doctorArabicName,
            department: e.department,
            shifts: e.shifts,
            timestamp: e.timestamp,
            mobileNumber: e.mobileNumber,
          });
        }
        writeCheckInsLocal(Array.from(dailyMap.values()));
      }
    }

    invalidateCheckinsCache();
    invalidateMonthlyCache();

    res.status(201).json({
      success: true,
      savedCount: validatedEntries.length,
      deletedCount,
      syncedToTodayCount,
      affectedDates: Array.from(affectedDatesSet).sort(),
      checkins: validatedEntries,
    });
  } catch (err: any) {
    console.error("Error in POST /api/checkins/weekly:", err);
    res.status(500).json({ error: err?.message || "Failed to save weekly roster." });
  }
});

// Get list of available roster dates with doctor and department counts
app.get(["/api/checkins/dates", "/checkins/dates"], async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    const [monthlyList, dailyList] = await Promise.all([
      readMonthlyCheckIns(),
      readCheckIns(),
    ]);
    const archiveList = readHistoricalArchiveLocal();

    const perDateMap = new Map<string, Map<string, CheckIn>>();
    const addRecord = (c: CheckIn) => {
      if (!c || !c.id) return;
      const enriched = enrichCheckIn(c);
      const dateStr = getEgyptDateStr(enriched.timestamp);
      if (!perDateMap.has(dateStr)) {
        perDateMap.set(dateStr, new Map());
      }
      const key = normalizeId(enriched.id) || normalizeName(enriched.doctorName);
      perDateMap.get(dateStr)!.set(key, enriched);
    };

    archiveList.forEach(addRecord);
    monthlyList.forEach(addRecord);
    dailyList.forEach(addRecord);

    const activeTodayDate = getEgyptDateInfo().isoDate;
    const datesSummary = Array.from(perDateMap.entries())
      .map(([date, docMap]) => {
        const docs = Array.from(docMap.values());
        const depts = new Set(docs.map(d => d.department));
        const info = getEgyptDateInfo(date, { autoReset: false });
        return {
          date,
          englishWeekday: info.englishWeekday,
          arabicWeekday: info.arabicWeekday,
          formattedDate: info.formattedDate,
          doctorsCount: docs.length,
          departmentsCount: depts.size,
          isToday: date === activeTodayDate,
          isUpcoming: date > activeTodayDate,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    res.json({
      activeTodayDate,
      dates: datesSummary,
    });
  } catch (err) {
    console.error("Error fetching roster dates:", err);
    res.status(500).json({ error: "Failed to read roster dates." });
  }
});

// Get check-ins for a specific date (YYYY-MM-DD)
app.get(["/api/checkins/by-date", "/checkins/by-date"], async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : "";
    const targetDate = normalizeSheetDateInput(dateParam || undefined);
    const list = await getCheckInsForSheetDate(targetDate);
    const dateInfo = getEgyptDateInfo(targetDate, { autoReset: false });
    res.json({
      date: targetDate,
      dateInfo,
      count: list.length,
      checkins: list,
    });
  } catch (err) {
    console.error("Error fetching check-ins by date:", err);
    res.status(500).json({ error: "Failed to read check-ins for the specified date." });
  }
});

// Add a doctor check-in to a specific date (or today) and sync across all sheets
app.post(["/api/checkins/by-date", "/checkins/by-date"], async (req, res) => {
  const { id, doctorName, doctorArabicName, department, shifts, mobileNumber, date, syncMasterProfile } = req.body;

  if (!id || !doctorName || !department) {
    return res.status(400).json({ error: "Missing required fields: ID, Doctor Name, or Department." });
  }
  if (!shifts || !Array.isArray(shifts) || shifts.length === 0) {
    return res.status(400).json({ error: "Please select at least one shift." });
  }

  const validShifts = ["Morning shift", "Long shift", "Evening shift", "Night shift", "24 shift"];
  const invalidShifts = shifts.filter((s: string) => !validShifts.includes(s));
  if (invalidShifts.length > 0) {
    return res.status(400).json({ error: `Invalid shift selected: ${invalidShifts.join(", ")}` });
  }

  try {
    const targetDate = normalizeSheetDateInput(date ? String(date).trim() : undefined);
    const saved = await upsertCheckInForDate(
      {
        id: String(id).trim(),
        doctorName: String(doctorName).trim(),
        doctorArabicName: String(doctorArabicName || doctorName).trim(),
        department: String(department).trim(),
        shifts,
        timestamp: "",
        mobileNumber: mobileNumber ? String(mobileNumber).trim() : "",
      },
      targetDate,
      {
        syncMasterProfile: syncMasterProfile !== false,
      }
    );
    res.status(201).json({
      success: true,
      date: targetDate,
      checkIn: saved,
      message: `Physician check-in saved for ${targetDate} and synced across all sheets.`,
    });
  } catch (err: any) {
    console.error("Error in POST /api/checkins/by-date:", err);
    res.status(500).json({ error: err?.message || "Failed to save check-in for date." });
  }
});

// Edit an existing doctor check-in on a specific date (or today) and sync across all sheets
app.put(["/api/checkins/by-date", "/checkins/by-date"], async (req, res) => {
  const {
    originalId,
    originalDate,
    originalTimestamp,
    id,
    doctorName,
    doctorArabicName,
    department,
    shifts,
    mobileNumber,
    date,
    syncMasterProfile,
  } = req.body;

  if (!id || !doctorName || !department) {
    return res.status(400).json({ error: "Missing required fields: ID, Doctor Name, or Department." });
  }
  if (!shifts || !Array.isArray(shifts) || shifts.length === 0) {
    return res.status(400).json({ error: "Please select at least one shift." });
  }

  const validShifts = ["Morning shift", "Long shift", "Evening shift", "Night shift", "24 shift"];
  const invalidShifts = shifts.filter((s: string) => !validShifts.includes(s));
  if (invalidShifts.length > 0) {
    return res.status(400).json({ error: `Invalid shift selected: ${invalidShifts.join(", ")}` });
  }

  try {
    const targetDate = normalizeSheetDateInput(date ? String(date).trim() : (originalDate ? String(originalDate).trim() : undefined));
    const saved = await upsertCheckInForDate(
      {
        id: String(id).trim(),
        doctorName: String(doctorName).trim(),
        doctorArabicName: String(doctorArabicName || doctorName).trim(),
        department: String(department).trim(),
        shifts,
        timestamp: originalTimestamp ? String(originalTimestamp) : "",
        mobileNumber: mobileNumber !== undefined ? String(mobileNumber).trim() : "",
      },
      targetDate,
      {
        originalId: originalId ? String(originalId).trim() : String(id).trim(),
        originalDate: originalDate ? String(originalDate).trim() : targetDate,
        originalTimestamp: originalTimestamp ? String(originalTimestamp) : undefined,
        syncMasterProfile: syncMasterProfile !== false,
      }
    );
    res.json({
      success: true,
      date: targetDate,
      checkIn: saved,
      message: `Physician check-in updated for ${targetDate} and synced across all sheets.`,
    });
  } catch (err: any) {
    console.error("Error in PUT /api/checkins/by-date:", err);
    res.status(500).json({ error: err?.message || "Failed to update check-in for date." });
  }
});

// Delete a doctor check-in from a specific date and sync across all sheets
app.delete(["/api/checkins/by-date/:id", "/checkins/by-date/:id"], async (req, res) => {
  const { id } = req.params;
  const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : (req.body?.date ? String(req.body.date).trim() : "");
  const timestampParam = typeof req.query.timestamp === "string" ? req.query.timestamp.trim() : (req.body?.timestamp ? String(req.body.timestamp).trim() : undefined);

  try {
    const targetDate = normalizeSheetDateInput(dateParam || undefined);
    const deleted = await deleteCheckInForDate(id, targetDate, timestampParam);
    if (!deleted) {
      return res.status(404).json({ error: "Check-in record not found for the specified date." });
    }
    res.json({
      success: true,
      date: targetDate,
      message: `Check-in deleted from ${targetDate} and synced across all sheets.`,
    });
  } catch (err: any) {
    console.error("Error in DELETE /api/checkins/by-date/:id:", err);
    res.status(500).json({ error: err?.message || "Failed to delete check-in for date." });
  }
});

// Get cumulative monthly check-ins (30-day rolling window) with active daily check-ins merged in
app.get(["/api/monthly-checkins", "/monthly-checkins", "/api/weekly-checkins", "/weekly-checkins"], async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    const monthlyList = await readMonthlyCheckIns();
    const dailyList = await readCheckIns();

    const mergedMap = new Map<string, CheckIn>();

    // First populate with 30-day rolling monthly check-ins
    monthlyList.forEach(c => {
      const enriched = enrichCheckIn(c);
      const dateStr = getEgyptDateStr(enriched.timestamp);
      const key = `${enriched.id.toLowerCase()}_${dateStr}`;
      mergedMap.set(key, enriched);
    });

    // Then overwrite or add with daily check-ins (ensuring latest data for today)
    dailyList.forEach(c => {
      const enriched = enrichCheckIn(c);
      const dateStr = getEgyptDateStr(enriched.timestamp);
      const key = `${enriched.id.toLowerCase()}_${dateStr}`;
      mergedMap.set(key, enriched);
    });

    res.json(Array.from(mergedMap.values()));
  } catch (err) {
    console.error("Error fetching merged monthly check-ins:", err);
    res.status(500).json({ error: "Failed to read monthly check-ins." });
  }
});

// Submit a check-in
app.post(["/api/checkins", "/checkins"], async (req, res) => {
  const { id, doctorName, doctorArabicName, department, shifts } = req.body;

  if (!id || !doctorName || !doctorArabicName || !department) {
    return res.status(400).json({ error: "Missing required fields: ID, names, or department." });
  }

  if (!shifts || !Array.isArray(shifts) || shifts.length === 0) {
    return res.status(400).json({ error: "Please select at least one shift." });
  }

  let finalShifts = [...shifts];
  
  // If the doctor chooses all 3 shifts, save the output as "24 shift"
  if (finalShifts.length === 3 && 
      finalShifts.includes("Morning shift") && 
      finalShifts.includes("Evening shift") && 
      finalShifts.includes("Night shift")) {
    finalShifts = ["24 shift"];
  }

  if (finalShifts.length > 3) {
    return res.status(400).json({ error: "You can select a maximum of 3 shifts." });
  }

  // Validate shift values
  const validShifts = ["Morning shift", "Long shift", "Evening shift", "Night shift", "24 shift"];
  const invalidShifts = finalShifts.filter(s => !validShifts.includes(s));
  if (invalidShifts.length > 0) {
    return res.status(400).json({ error: `Invalid shift selected: ${invalidShifts.join(", ")}` });
  }

  // Create new check-in with normalized department and look up mobile number
  const cleanId = id.trim().replace(/^(emp\.|emp)/i, "");
  const idKey = normalizeId(cleanId);
  const nameKey = normalizeName(doctorName);
  const docInDb = DOCTORS_BY_ID_MAP.get(idKey) || DOCTORS_BY_NAME_MAP.get(nameKey);

  // Detect if incoming Arabic name lacks Arabic characters while authoritative DB has real Arabic
  let resolvedArabicName = (doctorArabicName || "").trim();
  const hasArabic = (s: string) => /[\u0600-\u06FF]/.test(s);
  if (docInDb?.arabicName && hasArabic(docInDb.arabicName) && !hasArabic(resolvedArabicName)) {
    resolvedArabicName = docInDb.arabicName;
  }

  const mobileNumber = (req.body.mobileNumber ? String(req.body.mobileNumber).trim() : "") ||
                       (docInDb?.mobileNumber || "") ||
                       mobileNumbersByCodeMap.get(idKey) ||
                       mobileNumbersByNameMap.get(nameKey) ||
                       "";

  const newCheckIn: CheckIn = {
    id: cleanId,
    doctorName: (docInDb?.name || doctorName).trim(),
    doctorArabicName: resolvedArabicName || (docInDb?.arabicName || doctorName).trim(),
    department: normalizeDepartment(department),
    shifts: finalShifts,
    timestamp: new Date().toISOString(),
    mobileNumber
  };

  try {
    // Add to daily AND monthly 30-day cumulative check-ins
    await addCheckIn(newCheckIn);
    await addMonthlyCheckIn(newCheckIn);
    res.status(201).json({ success: true, checkIn: newCheckIn });
  } catch (err) {
    res.status(500).json({ error: "Failed to register check-in." });
  }
});

// Remove a check-in (supports optional ?date=YYYY-MM-DD&timestamp=... for historical dates)
app.delete(["/api/checkins/:id", "/checkins/:id"], async (req, res) => {
  const { id } = req.params;
  const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : "";
  const timestampParam = typeof req.query.timestamp === "string" ? req.query.timestamp.trim() : undefined;

  try {
    if (dateParam) {
      const deletedForDate = await deleteCheckInForDate(id, dateParam, timestampParam);
      if (!deletedForDate) {
        return res.status(404).json({ error: "Check-in not found for the selected date." });
      }
      return res.json({ success: true, message: "Check-in deleted from daily and monthly sheets." });
    }

    // Find the daily check-in first to get its timestamp for matching monthly record deletion
    const dailyCheckIns = await readCheckIns();
    const targetCheckIn = dailyCheckIns.find(c => normalizeId(c.id) === normalizeId(id));

    const deleted = await deleteCheckIn(id);
    if (targetCheckIn) {
      await deleteCheckInForDate(targetCheckIn.id, getEgyptDateStr(targetCheckIn.timestamp), targetCheckIn.timestamp);
    } else if (!deleted) {
      // Fallback: also try deleting from today's active sheet date in monthly_checkins
      const deletedFromTodayMonthly = await deleteCheckInForDate(id, getEgyptDateInfo().isoDate, timestampParam);
      if (!deletedFromTodayMonthly) {
        return res.status(404).json({ error: "Check-in not found." });
      }
    }

    res.json({ success: true, message: "Check-in deleted from daily and monthly sheets." });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete check-in." });
  }
});

// Clear all active daily check-ins (leaves monthly check-ins intact!)
app.post(["/api/checkins/clear", "/checkins/clear"], async (req, res) => {
  try {
    await clearAllCheckIns();
    res.json({ success: true, message: "All daily check-ins cleared." });
  } catch (err) {
    res.status(500).json({ error: "Failed to clear check-ins." });
  }
});

// Clear all monthly check-ins (with backward compatible clear-weekly route)
app.post(["/api/checkins/clear-monthly", "/checkins/clear-monthly", "/api/checkins/clear-weekly", "/checkins/clear-weekly"], async (req, res) => {
  try {
    await clearMonthlyCheckIns();
    res.json({ success: true, message: "All cumulative monthly check-ins cleared." });
  } catch (err) {
    res.status(500).json({ error: "Failed to clear monthly check-ins." });
  }
});

// Add/Update doctor phone number in persistent database
app.post("/api/doctors/phone", async (req, res) => {
  const { id, mobileNumber } = req.body;
  if (!id) {
    return res.status(400).json({ error: "Doctor ID is required." });
  }
  try {
    await saveCustomDoctorPhone(id, mobileNumber || "");
    res.json({ success: true, message: "Doctor phone number updated in persistent database." });
  } catch (err) {
    res.status(500).json({ error: "Failed to update doctor phone number." });
  }
});

// Edit check-in doctor's phone number (supports both active today and previous dates, and updates persistent database)
app.put("/api/checkins/:id/phone", async (req, res) => {
  const { id } = req.params;
  const { mobileNumber, date } = req.body;
  try {
    const idNorm = normalizeId(id);
    const targetDate = date ? normalizeSheetDateInput(String(date).trim()) : undefined;

    if (targetDate) {
      const dateCheckIns = await getCheckInsForSheetDate(targetDate);
      const targetCheckIn = dateCheckIns.find(c => normalizeId(c.id) === idNorm);
      if (!targetCheckIn) {
        return res.status(404).json({ error: "Check-in not found for the selected date." });
      }
      await upsertCheckInForDate(
        {
          ...targetCheckIn,
          mobileNumber: mobileNumber || "",
        },
        targetDate,
        {
          originalId: targetCheckIn.id,
          originalDate: targetDate,
          originalTimestamp: targetCheckIn.timestamp,
          syncMasterProfile: true,
        }
      );
      await saveCustomDoctorPhone(id, mobileNumber || "");
      return res.json({ success: true, message: "Checked-in doctor phone number updated across all sheets." });
    }

    // Find the daily check-in (or fallback to today's monthly sheet record)
    const dailyCheckIns = await readCheckIns();
    let targetCheckIn = dailyCheckIns.find(c => normalizeId(c.id) === idNorm);
    if (!targetCheckIn) {
      const todayCheckIns = await getCheckInsForSheetDate(getEgyptDateInfo().isoDate);
      targetCheckIn = todayCheckIns.find(c => normalizeId(c.id) === idNorm);
    }
    if (!targetCheckIn) {
      return res.status(404).json({ error: "Active check-in not found." });
    }

    // Update check-in mobile number
    const updatedCheckIn = {
      ...targetCheckIn,
      mobileNumber: mobileNumber || ""
    };

    // Update daily AND monthly/weekly check-in records!
    await addCheckIn(updatedCheckIn);
    await addWeeklyCheckIn(updatedCheckIn);

    // Also save to the persistent doctors database so future check-ins reuse it
    await saveCustomDoctorPhone(id, mobileNumber || "");

    res.json({ success: true, message: "Checked-in doctor phone number updated successfully." });
  } catch (err) {
    res.status(500).json({ error: "Failed to update checked-in doctor phone number." });
  }
});

// Save or update doctor in persistent database (IDs, names, department, phone)
app.post("/api/doctors/upsert", async (req, res) => {
  const { originalId, originalName, id, name, arabicName, department, mobileNumber } = req.body;
  if (!id || !name) {
    return res.status(400).json({ error: "ID and English Name are required." });
  }
  try {
    await saveCustomDoctorRecord({
      originalId: originalId || "",
      originalName: originalName || "",
      id,
      name,
      arabicName: arabicName || name,
      department: department || "General",
      mobileNumber: mobileNumber || ""
    });
    res.json({ success: true, message: "Doctor record saved successfully in persistent database." });
  } catch (err: any) {
    console.error("Error in /api/doctors/upsert:", err);
    res.status(500).json({ error: err?.message || "Failed to save doctor record." });
  }
});

// Delete doctor from persistent database
app.delete("/api/doctors/delete/:id", async (req, res) => {
  const { id } = req.params;
  const name = typeof req.query.name === "string" ? req.query.name : undefined;
  if (!id || !id.trim()) {
    return res.status(400).json({ error: "Doctor ID is required." });
  }
  try {
    await deleteCustomDoctorRecord(id.trim(), name?.trim());
    res.json({ success: true, message: "Doctor removed from persistent database." });
  } catch (err: any) {
    console.error(`[Doctor Delete Error] ID ${id}:`, err);
    res.status(500).json({ error: err.message || "Failed to delete doctor record." });
  }
});

// Batch Delete doctors from persistent database
app.post("/api/doctors/delete-batch", async (req, res) => {
  const { ids, items } = req.body;
  const listToDelete = items || ids;
  if (!listToDelete || !Array.isArray(listToDelete) || listToDelete.length === 0) {
    return res.status(400).json({ error: "An array of Doctor IDs or items is required." });
  }
  try {
    const deletedCount = await deleteCustomDoctorsBatch(listToDelete);
    res.json({ success: true, message: `${deletedCount} physician(s) removed from database successfully.` });
  } catch (err: any) {
    console.error("[Doctor Batch Delete Error]:", err);
    res.status(500).json({ error: err.message || "Failed to delete selected doctor records." });
  }
});

// Supabase Connection Status and Table Counts
app.get("/api/supabase/status", async (req, res) => {
  const config = getSupabaseConfig();
  if (!config.isConfigured) {
    return res.json({
      configured: false,
      message: "Supabase credentials not configured in environment variables (SUPABASE_URL and SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY).",
      counts: null,
    });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return res.json({
      configured: false,
      message: "Failed to initialize Supabase client.",
      counts: null,
    });
  }

  try {
    const [
      doctorsRes,
      checkinsRes,
      monthlyRes,
      weeklyRes,
      customDocsRes,
      customPhonesRes,
      deletedDocsRes,
    ] = await Promise.all([
      supabase.from("doctors").select("*", { count: "exact", head: true }),
      supabase.from("checkins").select("*", { count: "exact", head: true }),
      supabase.from("monthly_checkins").select("*", { count: "exact", head: true }),
      supabase.from("weekly_checkins").select("*", { count: "exact", head: true }),
      supabase.from("custom_doctors").select("*", { count: "exact", head: true }),
      supabase.from("custom_doctor_phones").select("*", { count: "exact", head: true }),
      supabase.from("deleted_doctors").select("*", { count: "exact", head: true }),
    ]);

    const hasError =
      doctorsRes.error ||
      checkinsRes.error ||
      (monthlyRes.error && weeklyRes.error) ||
      customDocsRes.error ||
      customPhonesRes.error ||
      deletedDocsRes.error;

    return res.json({
      configured: true,
      url: config.url,
      connected: !hasError,
      errors: hasError
        ? {
            doctors: doctorsRes.error?.message,
            checkins: checkinsRes.error?.message,
            monthly_checkins: monthlyRes.error?.message,
            weekly_checkins: weeklyRes.error?.message,
            custom_doctors: customDocsRes.error?.message,
            custom_doctor_phones: customPhonesRes.error?.message,
            deleted_doctors: deletedDocsRes.error?.message,
          }
        : null,
      counts: {
        doctors: doctorsRes.count ?? 0,
        checkins: checkinsRes.count ?? 0,
        monthly_checkins: monthlyRes.count ?? weeklyRes.count ?? 0,
        weekly_checkins: weeklyRes.count ?? 0,
        custom_doctors: customDocsRes.count ?? 0,
        custom_doctor_phones: customPhonesRes.count ?? 0,
        deleted_doctors: deletedDocsRes.count ?? 0,
      },
    });
  } catch (err: any) {
    return res.status(500).json({
      configured: true,
      url: config.url,
      connected: false,
      error: err.message || "Failed to query Supabase status",
    });
  }
});

// Save and update Supabase configuration in runtime and .env
app.post("/api/supabase/config", async (req, res) => {
  const { url, key, serviceRoleKey } = req.body;
  if (!url || !key) {
    return res.status(400).json({ error: "Supabase URL and Key are required." });
  }
  try {
    const cleanUrl = String(url).trim();
    const cleanKey = String(key).trim();
    const cleanRoleKey = serviceRoleKey ? String(serviceRoleKey).trim() : "";

    process.env.SUPABASE_URL = cleanUrl;
    process.env.SUPABASE_ANON_KEY = cleanKey;
    if (cleanRoleKey) {
      process.env.SUPABASE_SERVICE_ROLE_KEY = cleanRoleKey;
    }

    // Save to .env file if running in Node environment
    try {
      const envPath = path.join(process.cwd(), ".env");
      let envContent = "";
      if (fs.existsSync(envPath)) {
        envContent = fs.readFileSync(envPath, "utf-8");
      }
      const setVar = (content: string, k: string, v: string) => {
        const regex = new RegExp(`^${k}=.*$`, "m");
        if (regex.test(content)) {
          return content.replace(regex, `${k}="${v}"`);
        }
        return `${content.trim()}\n${k}="${v}"\n`;
      };
      envContent = setVar(envContent, "SUPABASE_URL", cleanUrl);
      envContent = setVar(envContent, "SUPABASE_ANON_KEY", cleanKey);
      if (cleanRoleKey) {
        envContent = setVar(envContent, "SUPABASE_SERVICE_ROLE_KEY", cleanRoleKey);
      }
      fs.writeFileSync(envPath, envContent.trim() + "\n", "utf-8");
    } catch (e) {
      console.warn("[Elite Server] Could not write .env file:", e);
    }

    // Reset supabase instance to pick up new config
    resetSupabaseClient();
    const client = getSupabase();
    if (!client) {
      return res.status(500).json({ error: "Failed to initialize Supabase client." });
    }

    // Test query
    const testRes = await client.from("doctors").select("id", { count: "exact", head: true });
    if (testRes.error) {
      return res.json({
        success: true,
        warning: `Credentials saved, but test query returned: ${testRes.error.message}. Please run the SQL schema migration in Supabase if tables do not exist yet.`,
        connected: false,
      });
    }

    // Re-synchronize memory and disk with Supabase
    await loadEnrichedDoctorsDatabase(true);

    return res.json({
      success: true,
      message: "Supabase connected and verified successfully!",
      connected: true,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to configure Supabase." });
  }
});

// Trigger Full Database Migration to Supabase
app.post("/api/supabase/migrate", async (req, res) => {
  const config = getSupabaseConfig();
  if (!config.isConfigured) {
    return res.status(400).json({
      success: false,
      error: "Supabase environment variables (SUPABASE_URL and SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY) are not configured.",
    });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return res.status(500).json({
      success: false,
      error: "Supabase client failed to initialize.",
    });
  }

  try {
    const results: any = {};

    // 1. Doctors Database - Deduplicate by unique primary key ID to guarantee no duplicate IDs in any batch
    const uniqueDoctorMap = new Map<string, any>();
    for (const d of NORMALIZED_DOCTORS_DATABASE) {
      const cleanId = String(d.id || "").trim();
      if (!cleanId) continue;
      uniqueDoctorMap.set(cleanId, {
        id: cleanId,
        name: d.name ? String(d.name).trim() : "",
        arabic_name: d.arabicName ? String(d.arabicName).trim() : (d.name ? String(d.name).trim() : ""),
        department: normalizeDepartment(cleanDepartment(d.department || "General")),
        mobile_number: d.mobileNumber ? String(d.mobileNumber).trim() : "",
        is_active: true,
      });
    }

    const doctorRecords = Array.from(uniqueDoctorMap.values());
    const BATCH_SIZE = 100;
    let insertedDoctors = 0;
    for (let i = 0; i < doctorRecords.length; i += BATCH_SIZE) {
      const batch = doctorRecords.slice(i, i + BATCH_SIZE);
      const { error } = await supabase.from("doctors").upsert(batch, { onConflict: "id" });
      if (error) {
        if (error.message && error.message.toLowerCase().includes("permission denied")) {
          throw new Error(`Permission denied for table 'doctors'. Please run the updated SQL Schema from the 'Supabase Migration' tab in your Supabase SQL Editor (to grant table access to anon and authenticated roles) or provide the SUPABASE_SERVICE_ROLE_KEY.`);
        }
        throw new Error(`Failed to upsert doctors table in Supabase: ${error.message}`);
      }
      insertedDoctors += batch.length;
    }
    results.doctors = insertedDoctors;

    // 2. Custom Doctors - Deduplicate by ID
    const customDocs = await loadCustomDoctors();
    if (customDocs.length > 0) {
      const uniqueCustomMap = new Map<string, any>();
      for (const c of customDocs) {
        const cleanId = String(c.id || "").trim();
        if (!cleanId) continue;
        uniqueCustomMap.set(cleanId, {
          id: cleanId,
          name: c.name ? String(c.name).trim() : "",
          arabic_name: c.arabicName ? String(c.arabicName).trim() : (c.name ? String(c.name).trim() : ""),
          department: c.department ? String(c.department).trim() : "General",
          mobile_number: c.mobileNumber ? String(c.mobileNumber).trim() : "",
          original_id: c.originalId ? String(c.originalId).trim() : "",
          updated_at: c.updatedAt || new Date().toISOString(),
        });
      }
      const formattedCustom = Array.from(uniqueCustomMap.values());
      const { error } = await supabase.from("custom_doctors").upsert(formattedCustom, { onConflict: "id" });
      if (error) throw new Error(`Failed to upsert custom_doctors in Supabase: ${error.message}`);
      results.custom_doctors = formattedCustom.length;
    } else {
      results.custom_doctors = 0;
    }

    // 3. Custom Doctor Phones - Deduplicate by ID
    const customPhones = await loadCustomDoctorsPhones();
    const uniquePhonesMap = new Map<string, any>();
    for (const [id, mobileNumber] of Object.entries(customPhones)) {
      const cleanId = String(id || "").trim();
      if (!cleanId) continue;
      uniquePhonesMap.set(cleanId, {
        id: cleanId,
        mobile_number: String(mobileNumber || "").trim(),
        updated_at: new Date().toISOString(),
      });
    }
    const phoneEntries = Array.from(uniquePhonesMap.values());
    if (phoneEntries.length > 0) {
      const { error } = await supabase.from("custom_doctor_phones").upsert(phoneEntries, { onConflict: "id" });
      if (error) throw new Error(`Failed to upsert custom_doctor_phones in Supabase: ${error.message}`);
      results.custom_doctor_phones = phoneEntries.length;
    } else {
      results.custom_doctor_phones = 0;
    }

    // 4. Deleted Doctors - Deduplicate by ID
    const deletedKeysSet = await loadDeletedDoctorsKeys();
    const uniqueDeletedMap = new Map<string, any>();
    for (const id of deletedKeysSet) {
      const cleanId = String(id || "").trim();
      if (!cleanId) continue;
      uniqueDeletedMap.set(cleanId, {
        id: cleanId,
        deleted_at: new Date().toISOString(),
      });
    }
    const deletedList = Array.from(uniqueDeletedMap.values());
    if (deletedList.length > 0) {
      const { error } = await supabase.from("deleted_doctors").upsert(deletedList, { onConflict: "id" });
      if (error) throw new Error(`Failed to upsert deleted_doctors in Supabase: ${error.message}`);
      results.deleted_doctors = deletedList.length;
    } else {
      results.deleted_doctors = 0;
    }

    // 5. Daily Check-ins - Deduplicate by doctor_id
    const dailyCheckins = readCheckInsLocal();
    if (dailyCheckins.length > 0) {
      await supabase.from("checkins").delete().neq("doctor_id", "__none__");
      const uniqueDaily = new Map<string, any>();
      for (const c of dailyCheckins) {
        const cleanId = String(c.id || "").trim();
        if (!cleanId) continue;
        uniqueDaily.set(cleanId.toLowerCase(), {
          doctor_id: cleanId,
          doctor_name: c.doctorName || "",
          doctor_arabic_name: c.doctorArabicName || c.doctorName || "",
          department: c.department || "General",
          shifts: Array.isArray(c.shifts) ? c.shifts : [],
          mobile_number: c.mobileNumber || "",
          checkin_timestamp: c.timestamp || new Date().toISOString(),
          checkin_date: getEgyptDateStr(c.timestamp || new Date().toISOString()),
        });
      }
      const formattedDaily = Array.from(uniqueDaily.values());
      const { error } = await supabase.from("checkins").upsert(formattedDaily, { onConflict: "doctor_id" });
      if (error) {
        // Fallback to insert
        const { error: insErr } = await supabase.from("checkins").insert(formattedDaily);
        if (insErr) throw new Error(`Failed to insert checkins in Supabase: ${insErr.message}`);
      }
      results.checkins = formattedDaily.length;
    } else {
      results.checkins = 0;
    }

    // 6. Monthly Check-ins (30-day rolling window) & Weekly Check-ins
    const monthlyCheckins = await pruneMonthlyCheckInsTo30Days(readMonthlyCheckInsLocal());
    if (monthlyCheckins.length > 0) {
      await Promise.all([
        supabase.from("monthly_checkins").delete().neq("doctor_id", "__none__"),
        supabase.from("weekly_checkins").delete().neq("doctor_id", "__none__"),
      ]);

      const uniqueMonthly = new Map<string, any>();
      for (const w of monthlyCheckins) {
        const cleanId = String(w.id || "").trim();
        if (!cleanId) continue;
        const ts = w.timestamp || new Date().toISOString();
        const dateStr = getEgyptDateStr(ts);
        const key = `${cleanId.toLowerCase()}_${dateStr}`;
        uniqueMonthly.set(key, {
          doctor_id: cleanId,
          doctor_name: w.doctorName || "",
          doctor_arabic_name: w.doctorArabicName || w.doctorName || "",
          department: w.department || "General",
          shifts: Array.isArray(w.shifts) ? w.shifts : [],
          mobile_number: w.mobileNumber || "",
          checkin_timestamp: ts,
          checkin_date: dateStr,
        });
      }
      const formattedMonthly = Array.from(uniqueMonthly.values());
      for (let i = 0; i < formattedMonthly.length; i += 100) {
        const batch = formattedMonthly.slice(i, i + 100);
        const { error: monErr } = await supabase.from("monthly_checkins").upsert(batch, { onConflict: "doctor_id,checkin_date" });
        if (monErr) {
          const { error: insErr } = await supabase.from("monthly_checkins").insert(batch);
          if (insErr) console.error("Warning: monthly_checkins insert:", insErr.message);
        }
        // Also keep legacy weekly table synchronized
        const { error: wkErr } = await supabase.from("weekly_checkins").upsert(batch, { onConflict: "doctor_id,checkin_date" });
        if (wkErr) {
          try {
            await supabase.from("weekly_checkins").insert(batch);
          } catch {}
        }
      }
      results.monthly_checkins = formattedMonthly.length;
      results.weekly_checkins = formattedMonthly.length;
    } else {
      results.monthly_checkins = 0;
      results.weekly_checkins = 0;
    }

    res.json({
      success: true,
      message: "Database migration to Supabase completed successfully!",
      results,
    });
  } catch (err: any) {
    console.error("[Supabase Migration Error]:", err);
    res.status(500).json({
      success: false,
      error: err.message || "Database migration failed.",
    });
  }
});


// Serve Frontend using Vite or static assets
async function startServer() {
  // Only run eager boot sync & background polling timers on long-running local/VPS Node processes.
  // On Vercel Fluid Compute, background intervals keep instances alive & waste Provisioned Memory,
  // and eager 4-table doctor sync bloats cold starts for webhooks/prayer endpoints.
  if (!process.env.VERCEL) {
    // Non-blocking background delta sync with Supabase
    loadEnrichedDoctorsDatabase(true).catch(err => {
      console.warn("[Elite Server] Background doctors delta sync:", err);
    });

    // Periodically check and clean up expired check-ins & poll Green-API journal every 20 seconds
    setInterval(() => {
      cleanupExpiredCheckIns().catch(err => {
        console.error("[Elite Server] Background cleanup check-ins failed:", err);
      });
      runOpportunisticJournalPoll(
        async (callDate?: string) => getMonthlyCheckinsForDate(callDate),
        60000
      ).catch(err => {
        console.error("[Elite Server] Background doctor call poll failed:", err);
      });
    }, 20000);
  }

  // Global JSON error response handler (ensures API never responds with raw HTML <!DOCTYPE>)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err) {
      console.error(`[API Error] ${req.method} ${req.url}:`, err);
      const status = err.status || err.statusCode || 500;
      return res.status(status).json({
        success: false,
        error: err.message || "Internal Server Error",
        status
      });
    }
    next();
  });

  if (process.env.NODE_ENV !== "production" && !process.env.VERCEL) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else if (!process.env.VERCEL) {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Only bind to app port if we are not deployed on Vercel as a serverless function
  if (!process.env.VERCEL) {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`[Elite Server] Hospital Check-In running on http://0.0.0.0:${PORT}`);
    });
  }
}

startServer();

export default app;
