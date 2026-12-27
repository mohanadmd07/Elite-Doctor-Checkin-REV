/**
 * DOCTOR CALL DISPATCHER SERVICE
 * Elite Hospital Physician Check-in System
 * 
 * Handles incoming WhatsApp Doctor Calls via Green-API webhook:
 * 1. Parses DoctorCall metadata (category, room, department, patient, etc.)
 * 2. Resolves active shift according to Africa/Cairo time
 * 3. Matches attending doctors from today's check-ins
 * 4. Normalizes Egyptian phone numbers and dispatches WhatsApp alert with @mentions
 * 5. Persists call records to Supabase & local JSON fallback
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { normalizeSpecialty, SPECIALTY_OPTIONS } from "../data/specialties.js";
import { getSupabase, fetchAllRowsFromSupabase } from "../db/supabase.js";
import { getGatewayDoctorGroup, getGatewayMode, getGatewayTestGroup, putInGatewayMailbox } from "./gatewayMailbox.js";

const DATA_DIR = process.env.VERCEL ? "/tmp" : path.join(process.cwd(), "data");
const DOCTOR_CALLS_FILE = path.join(DATA_DIR, "doctor_calls.json");
const AUDIT_LOGS_FILE = path.join(DATA_DIR, "webhook_audit_logs.json");

export interface ParsedDoctorCall {
  category: string;
  departmentRaw: string;
  canonicalDepartment: string;
  room: string;
  location?: string;
  callerName?: string;
  callDate?: string;
  patientBarcode?: string;
  patientName?: string;
  admittingPhysician?: string;
  bed?: string;
  notes?: string;
  rawMessage: string;
}

export interface DispatchedDoctorInfo {
  id: string;
  name: string;
  arabicName?: string;
  phone: string;
  waPhone: string;
  shifts: string[];
}

export interface DoctorCallRecord {
  id: string;
  callDate: string; // YYYY-MM-DD in Cairo
  createdAt: string; // ISO string
  room: string;
  department: string;
  rawDepartment: string;
  patientName: string;
  patientBarcode: string;
  admittingPhysician: string;
  callerName: string;
  dispatchedDoctors: DispatchedDoctorInfo[];
  status: "dispatched" | "no_doctor_present" | "failed" | "paused";
  notes?: string;
  rawMessage: string;
}

// In-memory deduplication cache (48-hour TTL to cover 24h Green-API journal lookback)
const processedMessageIds = new Map<string, number>();
const DEDUPLICATION_TTL_MS = 48 * 60 * 60 * 1000;

// In-memory content-fingerprint deduplication cache (10-minute TTL to block identical re-posts with different idMessage)
const recentCallFingerprints = new Map<string, number>();
const CONTENT_DEDUPE_WINDOW_MS = 10 * 60 * 1000;

export function hasProcessedMessageId(messageId: string): boolean {
  if (!messageId) return false;
  const now = Date.now();
  for (const [id, timestamp] of processedMessageIds.entries()) {
    if (now - timestamp > DEDUPLICATION_TTL_MS) {
      processedMessageIds.delete(id);
    }
  }
  return processedMessageIds.has(messageId);
}

export function markMessageIdProcessed(messageId: string): void {
  if (!messageId) return;
  processedMessageIds.set(messageId, Date.now());
}

export function isDuplicateMessage(messageId: string): boolean {
  if (!messageId) return false;
  if (hasProcessedMessageId(messageId)) {
    return true;
  }
  markMessageIdProcessed(messageId);
  return false;
}

export function buildDoctorCallFingerprint(params: {
  callDate: string;
  department: string;
  room: string;
  patientBarcode?: string;
  patientName?: string;
  notes?: string;
  rawMessage?: string;
}): string {
  const norm = (val?: string) => {
    const cleaned = cleanWhatsAppText(val || "").trim().toLowerCase().replace(/\s+/g, " ");
    return cleaned === "n/a" ? "" : cleaned;
  };
  const datePart = norm(params.callDate);
  const deptPart = norm(params.department);
  const roomPart = norm(params.room);
  const barcodePart = norm(params.patientBarcode);
  const patientPart = norm(params.patientName);
  const notesPart = norm(params.notes);

  const hasIdentifyingPatientOrNotes = Boolean(barcodePart || patientPart || notesPart);
  const fallbackRaw = hasIdentifyingPatientOrNotes ? "" : norm(params.rawMessage);

  const canonical = [datePart, deptPart, roomPart, barcodePart, patientPart, notesPart, fallbackRaw].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

export function hasRecentCallFingerprint(fingerprint: string): boolean {
  if (!fingerprint) return false;
  const now = Date.now();
  for (const [fp, ts] of recentCallFingerprints.entries()) {
    if (now - ts > CONTENT_DEDUPE_WINDOW_MS) {
      recentCallFingerprints.delete(fp);
    }
  }
  return recentCallFingerprints.has(fingerprint);
}

export function markCallFingerprintProcessed(fingerprint: string): void {
  if (!fingerprint) return;
  recentCallFingerprints.set(fingerprint, Date.now());
}

export function resetDoctorCallDedupeStateForTests(): void {
  processedMessageIds.clear();
  recentCallFingerprints.clear();
  lastQuotaRecoveryMs = 0;
  lastOpportunisticJournalPollMs = 0;
  inFlightPollPromise = null;
}

// =========================================================================
// REAL-TIME AUDIT LOGGING FOR INCOMING WEBHOOKS & POLLS
// =========================================================================

export interface WebhookAuditLog {
  id: string;
  timestamp: string; // ISO string
  displayTime: string; // Cairo time
  source: "webhook" | "poll" | "simulation";
  senderChatId: string;
  senderName?: string;
  typeWebhook: string;
  textSnippet: string;
  handled: boolean;
  status?: string;
  reason?: string;
  matchedDoctors?: string[];
}

const RECENT_WEBHOOK_LOGS: WebhookAuditLog[] = [];
const MAX_AUDIT_LOGS = 50;

function readAuditLogsLocal(): WebhookAuditLog[] {
  try {
    if (fs.existsSync(AUDIT_LOGS_FILE)) {
      const content = fs.readFileSync(AUDIT_LOGS_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    // Ignore
  }
  return [];
}

function writeAuditLogsLocal(logs: WebhookAuditLog[]) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify(logs.slice(0, MAX_AUDIT_LOGS), null, 2), "utf-8");
  } catch (err) {
    // Ignore
  }
}

export function recordWebhookAuditLog(log: Omit<WebhookAuditLog, "id" | "timestamp" | "displayTime">) {
  const now = new Date();
  const cairoTime = now.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo" });
  const entry: WebhookAuditLog = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now.toISOString(),
    displayTime: cairoTime,
    ...log
  };
  RECENT_WEBHOOK_LOGS.unshift(entry);
  if (RECENT_WEBHOOK_LOGS.length > MAX_AUDIT_LOGS) {
    RECENT_WEBHOOK_LOGS.pop();
  }
  writeAuditLogsLocal(RECENT_WEBHOOK_LOGS);
}

export function getRecentWebhookAuditLogs(): WebhookAuditLog[] {
  if (RECENT_WEBHOOK_LOGS.length === 0) {
    const fileLogs = readAuditLogsLocal();
    if (fileLogs.length > 0) {
      RECENT_WEBHOOK_LOGS.push(...fileLogs);
    }
  }
  return [...RECENT_WEBHOOK_LOGS];
}

/**
 * Clean invisible unicode formatting characters common in WhatsApp and Arabic text,
 * as well as WhatsApp markdown formatting characters (*, ~, `, _)
 */
export function cleanWhatsAppText(text: string): string {
  if (!text || typeof text !== "string") return "";
  return text
    // Strip invisible zero-width chars and bidirectional marks with EMPTY STRING
    .replace(/[\u200B-\u200F\u061C\uFEFF\u202A-\u202E]/g, "")
    // Normalize line endings
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    // Strip WhatsApp markdown formatting delimiters (*bold*, ~strike~, `code`)
    .replace(/[*~`]/g, "")
    // Strip markdown formatting underscores around words (_italic_)
    .replace(/(^|[\s:：\-])_+([^_]+)_+($|[\s:：\-])/g, "$1$2$3");
}

/**
 * Parses multiline WhatsApp text matching DoctorCall format
 */
export function parseDoctorCallMessage(rawMessageText: string): ParsedDoctorCall | null {
  if (!rawMessageText || typeof rawMessageText !== "string") return null;

  const messageText = cleanWhatsAppText(rawMessageText);

  // Strict trigger: Message MUST explicitly contain "DoctorCall" (or "Doctor Call")
  const hasDoctorCallKeyword = /doctor[\s_-]*call/i.test(messageText);
  if (!hasDoctorCallKeyword) return null;

  const getField = (regex: RegExp): string => {
    const m = messageText.match(regex);
    return m ? m[1].trim() : "";
  };

  const rawCategory = getField(/(?:category|الفئة)\s*[:：-]\s*([^\r\n]+)/i);

  // Strictly reject non-doctor categories (e.g. Catering, Housekeeping, Maintenance, Kitchen, etc.)
  if (rawCategory && !/doctor[\s_-]*call/i.test(rawCategory) && !/doctor/i.test(rawCategory)) {
    return null;
  }

  const category = rawCategory || "DoctorCall";
  let departmentRaw =
    getField(/(?:group|specialty|speciality|department|dept|service|القسم|قسم|التخصص|تخصص|المجموعة)\s*[:：-]\s*([^\r\n]+)/i);

  // Fallback: If department header was not explicitly labelled, search text against known specialties
  if (!departmentRaw) {
    for (const opt of SPECIALTY_OPTIONS) {
      if (opt.labelAr && messageText.includes(opt.labelAr)) {
        departmentRaw = opt.labelAr;
        break;
      }
      if (opt.labelEn && new RegExp(`\\b${opt.labelEn}\\b`, "i").test(messageText)) {
        departmentRaw = opt.labelEn;
        break;
      }
    }
  }

  const callerName =
    getField(/(?:by|caller|from|بواسطة|التمريض|ممرض|ممرضة)\s*[:：-]\s*([^\r\n]+)/i);
  const callDate =
    getField(/(?:date|التاريخ|وقت)\s*[:：-]\s*([^\r\n]+)/i);
  const location =
    getField(/(?:location|المكان|الدور)\s*[:：-]\s*([^\r\n]+)/i);

  // Extract room from Sub.Location or Bed or Room
  let room = getField(/(?:sub\.?\s*location|الغرفة|غرفة)\s*[:：-]\s*(?:room\s*)?([^\r\n]+)/i);
  if (!room) {
    room = getField(/(?:room|غرفة)\s*[:：-]\s*([^\r\n]+)/i);
  }
  if (!room) {
    room = getField(/(?:bed|سرير)\s*[:：-]\s*(?:bed\s*)?([^\r\n]+)/i);
  }
  if (!room) {
    const freeRoomMatch = messageText.match(/(?:غرفة|room|سرير|bed)\s*([A-Za-z0-9\-]+)/i);
    if (freeRoomMatch) {
      room = freeRoomMatch[1].trim();
    }
  }
  if (room) {
    room = room.replace(/^(?:room|غرفة|bed|سرير)\s*/i, "").trim();
  } else {
    room = "N/A";
  }

  const patientBarcode =
    getField(/(?:patient\s*barcode|barcode|باركود)\s*[:：-]\s*([^\r\n]+)/i);
  const patientName =
    getField(/(?:patient\s*name|patient|المريض|اسم\s*المريض)\s*[:：-]\s*([^\r\n]+)/i);
  const admittingPhysician =
    getField(/(?:admitting\s*phys(?:ician)?|physician|طبيب\s*الدخول)\s*[:：-]\s*([^\r\n]+)/i);
  const bed = getField(/(?:bed|سرير)\s*[:：-]\s*([^\r\n]+)/i);

  // Extract trailing notes / clinical request reason (e.g. "المرور على الحالة")
  let notes = "";
  const bedMatch = messageText.match(/(?:bed|سرير)\s*[:：-]\s*[^\r\n]+/i);
  if (bedMatch && bedMatch.index !== undefined) {
    const afterBed = messageText.slice(bedMatch.index + bedMatch[0].length).trim();
    if (afterBed) {
      notes = afterBed;
    }
  } else if (/مرور\s*على\s*الحالة/i.test(messageText)) {
    notes = "المرور على الحالة";
  }

  // Normalize Department to canonical hospital specialty
  const { department: canonicalDepartment } = normalizeSpecialty(departmentRaw);

  return {
    category,
    departmentRaw,
    canonicalDepartment,
    room,
    location,
    callerName,
    callDate,
    patientBarcode,
    patientName,
    admittingPhysician,
    bed,
    notes,
    rawMessage: rawMessageText
  };
}

/**
 * Disambiguates date parts (first, second, year) between MM/DD/YYYY and DD/MM/YYYY.
 *
 * Rules:
 * 1. If first > 12 && second <= 12: first must be Day, second must be Month (DD/MM/YYYY).
 * 2. If second > 12 && first <= 12: first must be Month, second must be Day (MM/DD/YYYY).
 * 3. If both first <= 12 && second <= 12 (e.g. 11/1/2026 or 1/11/2026):
 *    Compare Candidate A (MM/DD/YYYY, standard EHR/HIS format) vs Candidate B (DD/MM/YYYY)
 *    against referenceTime in Cairo timezone. The candidate with the smallest absolute
 *    calendar distance to referenceTime wins. If tied, default to Candidate A (MM/DD/YYYY).
 */
export function disambiguateDateParts(
  first: number,
  second: number,
  rawYear: string | number,
  referenceTime: Date = new Date()
): { month: string; day: string; year: string } {
  let yearNum = typeof rawYear === "number" ? rawYear : parseInt(String(rawYear).trim(), 10);
  if (isNaN(yearNum)) {
    yearNum = 2026;
  } else if (yearNum < 100) {
    yearNum = yearNum >= 70 ? 1900 + yearNum : 2000 + yearNum;
  }
  const year = String(yearNum);

  // If first > 12, it must be the day (DD/MM/YYYY)
  if (first > 12 && second <= 12) {
    return {
      month: String(second).padStart(2, "0"),
      day: String(first).padStart(2, "0"),
      year
    };
  }

  // If second > 12, it must be the day (MM/DD/YYYY)
  if (second > 12 && first <= 12) {
    return {
      month: String(first).padStart(2, "0"),
      day: String(second).padStart(2, "0"),
      year
    };
  }

  // Both first <= 12 and second <= 12: disambiguate against referenceTime in Cairo timezone
  const refFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const refParts = refFormatter.formatToParts(referenceTime);
  const refY = parseInt(refParts.find(p => p.type === "year")?.value || String(yearNum), 10);
  const refM = parseInt(refParts.find(p => p.type === "month")?.value || "1", 10);
  const refD = parseInt(refParts.find(p => p.type === "day")?.value || "1", 10);
  const refUtc = Date.UTC(refY, refM - 1, refD);

  // Candidate A: MM/DD/YYYY (first = month, second = day)
  const candAUtc = Date.UTC(yearNum, first - 1, second);
  // Candidate B: DD/MM/YYYY (first = day, second = month)
  const candBUtc = Date.UTC(yearNum, second - 1, first);

  const diffA = Math.abs(candAUtc - refUtc);
  const diffB = Math.abs(candBUtc - refUtc);

  if (diffB < diffA) {
    // Candidate B is strictly closer to the current Cairo operational date
    return {
      month: String(second).padStart(2, "0"),
      day: String(first).padStart(2, "0"),
      year
    };
  }

  // Default to Candidate A (MM/DD/YYYY from EHR format) or when tied
  return {
    month: String(first).padStart(2, "0"),
    day: String(second).padStart(2, "0"),
    year
  };
}

/**
 * Parses diverse date formats found in DoctorCall messages into ISO YYYY-MM-DD
 * Handles:
 * - Egyptian/Arabic date strings: "14‏/10‏/2026 9:23:12 م" -> "2026-10-14"
 * - US formatted date strings: "10/14/2026, 7:16:39 PM" -> "2026-10-14"
 * - ISO date strings: "2026-10-14" -> "2026-10-14"
 * - Disambiguates ambiguous dates (e.g. 11/1/2026 on Nov 1st -> 2026-11-01)
 * - Normalizes Arabic numerals (٠-٩) and Unicode RTL/LTR markers
 */
export function parseDoctorCallDate(dateStr?: string, referenceTime: Date = new Date()): string | null {
  if (!dateStr || typeof dateStr !== "string") return null;

  // Convert Arabic numerals to ASCII
  const asciiStr = dateStr.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  // Strip RTL/LTR marks, zero-width characters, and BOM (replace with EMPTY STRING, NOT SPACE)
  const cleaned = asciiStr.replace(/[\u200B-\u200F\u061C\uFEFF\u202A-\u202E]/g, "").trim();

  // 1. Check for standard ISO format: YYYY-MM-DD
  const isoMatch = cleaned.match(/(\d{4})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, "0");
    const d = isoMatch[3].padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  // 2. Check for DD/MM/YYYY or MM/DD/YYYY (support 2 or 4 digit years)
  const partsMatch = cleaned.match(/(\d{1,2})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{2,4})/);
  if (partsMatch) {
    const first = parseInt(partsMatch[1], 10);
    const second = parseInt(partsMatch[2], 10);
    const { year, month, day } = disambiguateDateParts(first, second, partsMatch[3], referenceTime);
    return `${year}-${month}-${day}`;
  }

  return null;
}

/**
 * Returns hospital operational duty date in Africa/Cairo (YYYY-MM-DD).
 * Hospital shift boundary rule:
 * A hospital day's shifts (including Night and 24-hr shifts) conclude at 08:00 AM the following morning.
 * Therefore, any time between 00:00:00 and 07:59:59 Egypt time belongs to the PREVIOUS day's duty roster.
 * From 08:00:00 onward belongs to CURRENT day's duty roster.
 */
export function getHospitalDutyDate(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    hourCycle: "h23"
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find(p => p.type === "year")?.value || "";
  const month = parts.find(p => p.type === "month")?.value || "";
  const day = parts.find(p => p.type === "day")?.value || "";
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);

  const d = new Date(`${year}-${month}-${day}T12:00:00Z`);
  if (hour < 8) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d.toISOString().split("T")[0];
}

/**
 * Resolves the operational hospital roster date from a call message.
 * Extracts the calendar date and the time from the message string.
 * If the time is before 08:00 AM Egypt time (or if no time is in the message and referenceTime is before 08:00 AM),
 * the duty date is resolved to the PREVIOUS day (calendar date minus 1 day).
 * This ensures night shifts and early morning calls (00:00 - 08:00 AM) match the active on-duty doctors.
 */
export function resolveHospitalDutyDate(callDateStr?: string, referenceTime: Date = new Date()): string {
  if (!callDateStr || typeof callDateStr !== "string") {
    return getHospitalDutyDate(referenceTime);
  }

  const asciiStr = callDateStr.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const cleaned = asciiStr.replace(/[\u200B-\u200F\u061C\uFEFF\u202A-\u202E]/g, "").trim();

  let year = "";
  let month = "";
  let day = "";

  const isoMatch = cleaned.match(/(\d{4})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{1,2})/);
  if (isoMatch) {
    year = isoMatch[1];
    month = isoMatch[2].padStart(2, "0");
    day = isoMatch[3].padStart(2, "0");
  } else {
    const partsMatch = cleaned.match(/(\d{1,2})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{2,4})/);
    if (partsMatch) {
      const first = parseInt(partsMatch[1], 10);
      const second = parseInt(partsMatch[2], 10);
      const parts = disambiguateDateParts(first, second, partsMatch[3], referenceTime);
      year = parts.year;
      month = parts.month;
      day = parts.day;
    }
  }

  if (!year || !month || !day) {
    return getHospitalDutyDate(referenceTime);
  }

  // Extract time from the string if present (e.g. "9:23:12 م", "02:15:00 ص", "7:16:39 PM", "14:30")
  let callHour: number | null = null;
  const timeMatch = cleaned.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([^\d\s\r\n,]+)?/);
  if (timeMatch) {
    let h = parseInt(timeMatch[1], 10);
    const meridian = (timeMatch[3] || "").trim().toLowerCase();
    const isPM = meridian.startsWith("م") || meridian.startsWith("p");
    const isAM = meridian.startsWith("ص") || meridian.startsWith("a");

    if (isPM && h < 12) h += 12;
    if (isAM && h === 12) h = 0;
    callHour = h;
  }

  const parsedCalendarDate = `${year}-${month}-${day}`;

  // If time was not specified in the date string:
  // When the date string is today's Cairo calendar date (e.g. "2026-10-17" after midnight),
  // use the referenceTime's Cairo hour so calls/previews before 8:00 AM Egypt time resolve to the previous day ("2026-10-16").
  if (callHour === null) {
    const refFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Cairo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      hourCycle: "h23"
    });
    const refParts = refFormatter.formatToParts(referenceTime);
    const refYear = refParts.find(p => p.type === "year")?.value || "";
    const refMonth = refParts.find(p => p.type === "month")?.value || "";
    const refDay = refParts.find(p => p.type === "day")?.value || "";
    const refHour = parseInt(refParts.find(p => p.type === "hour")?.value || "0", 10);
    const refCairoCalDate = `${refYear}-${refMonth}-${refDay}`;

    if (parsedCalendarDate === refCairoCalDate) {
      callHour = refHour;
    } else {
      callHour = 12;
    }
  }

  const d = new Date(`${year}-${month}-${day}T12:00:00Z`);
  // If before 08:00 AM, operational duty date belongs to the PREVIOUS day
  if (callHour < 8) {
    d.setUTCDate(d.getUTCDate() - 1);
  }

  return d.toISOString().split("T")[0];
}

/**
 * Calculates current active shift(s) according to Africa/Cairo local time
 * Hospital shifts defined in Elite Hospital:
 * - Morning shift: 08:00 AM - 02:00 PM (480 - 840 min)
 * - Long shift:    08:00 AM - 08:00 PM (480 - 1200 min)
 * - Evening shift: 02:00 PM - 08:00 PM (840 - 1200 min)
 * - Night shift:   08:00 PM - 08:00 AM (1200 - 480 min next day)
 * - 24 shift:      Covers all 24 hours
 *
 * Operational Rules:
 * - Morning: 8 AM to 2 PM (08:00 - 14:00)
 * - Long: 8 AM to 8 PM (08:00 - 20:00) covers Morning and Evening
 * - Evening: 2 PM to 8 PM (14:00 - 20:00)
 * - Night: 8 PM to 8 AM (20:00 - 08:00)
 * - When a call is after 8 PM (20:00 - 08:00 Cairo time), calls are routed strictly to doctors on Night shifts only
 *   (Night shift and 24 shift). Evening shift and Long shift conclude at 8:00 PM.
 */
export function getCairoActiveShifts(date: Date = new Date()): string[] {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23"
  });
  const parts = formatter.formatToParts(date);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const timeInMinutes = hour * 60 + minute;

  const activeShifts: string[] = [];

  // Morning shift: 8:00 AM (480 min) - 2:00 PM (840 min)
  if (timeInMinutes >= 8 * 60 && timeInMinutes < 14 * 60) {
    activeShifts.push("Morning shift");
  }

  // Long shift: 8:00 AM (480 min) - 8:00 PM (1200 min)
  if (timeInMinutes >= 8 * 60 && timeInMinutes < 20 * 60) {
    activeShifts.push("Long shift");
  }

  // Evening shift: 2:00 PM (840 min) - 8:00 PM (1200 min)
  if (timeInMinutes >= 14 * 60 && timeInMinutes < 20 * 60) {
    activeShifts.push("Evening shift");
  }

  // Night shift: 8:00 PM (1200 min) - 8:00 AM (480 min next day)
  // After 8:00 PM, calls are routed to Night shifts only
  if (timeInMinutes >= 20 * 60 || timeInMinutes < 8 * 60) {
    activeShifts.push("Night shift");
  }

  // 24 shift covers all hours
  activeShifts.push("24 shift");

  return activeShifts;
}

/**
 * Resolves the operational Date object in Cairo time for a call message.
 * Extracts the calendar date and the time from the message string.
 * If the time is present (e.g. "9:23:12 م", "10:00:00 AM"), returns a Date object
 * corresponding to that Cairo time.
 * If no time is found in the message, defaults to referenceTime.
 */
export function resolveHospitalCallDate(callDateStr?: string, referenceTime: Date = new Date()): Date {
  if (!callDateStr || typeof callDateStr !== "string") {
    return referenceTime;
  }

  const asciiStr = callDateStr.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const cleaned = asciiStr.replace(/[\u200B-\u200F\u061C\uFEFF\u202A-\u202E]/g, "").trim();

  const timeMatch = cleaned.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([^\d\s\r\n,]+)?/);
  if (!timeMatch) {
    return referenceTime;
  }

  let h = parseInt(timeMatch[1], 10);
  const min = parseInt(timeMatch[2], 10);
  const sec = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
  const meridian = (timeMatch[4] || "").trim().toLowerCase();
  const isPM = meridian.startsWith("م") || meridian.startsWith("p");
  const isAM = meridian.startsWith("ص") || meridian.startsWith("a");

  if (isPM && h < 12) h += 12;
  if (isAM && h === 12) h = 0;

  const tzString = referenceTime.toLocaleString("en-US", {
    timeZone: "Africa/Cairo",
    timeZoneName: "longOffset"
  });
  const offsetMatch = tzString.match(/GMT([+-])(\d+)(?::(\d+))?/);
  let offsetMinutes = 180; // default UTC+3
  if (offsetMatch) {
    const sign = offsetMatch[1] === "+" ? 1 : -1;
    const hours = parseInt(offsetMatch[2], 10);
    const mins = offsetMatch[3] ? parseInt(offsetMatch[3], 10) : 0;
    offsetMinutes = sign * (hours * 60 + mins);
  }

  let year = "";
  let month = "";
  let day = "";

  const isoMatch = cleaned.match(/(\d{4})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{1,2})/);
  if (isoMatch) {
    year = isoMatch[1];
    month = isoMatch[2].padStart(2, "0");
    day = isoMatch[3].padStart(2, "0");
  } else {
    const partsMatch = cleaned.match(/(\d{1,2})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{2,4})/);
    if (partsMatch) {
      const first = parseInt(partsMatch[1], 10);
      const second = parseInt(partsMatch[2], 10);
      const parts = disambiguateDateParts(first, second, partsMatch[3], referenceTime);
      year = parts.year;
      month = parts.month;
      day = parts.day;
    }
  }

  if (!year || !month || !day) {
    return referenceTime;
  }

  const yNum = parseInt(year, 10);
  const mNum = parseInt(month, 10);
  const dNum = parseInt(day, 10);

  const utcMillis = Date.UTC(yNum, mNum - 1, dNum, h, min, sec) - offsetMinutes * 60 * 1000;
  return new Date(utcMillis);
}

/**
 * Determines whether a doctor's registered shifts match current active shift(s)
 */
export function matchesActiveShift(doctorShifts: string[], activeShifts: string[]): boolean {
  if (!doctorShifts || !Array.isArray(doctorShifts) || doctorShifts.length === 0) return false;

  const docShiftsLower = doctorShifts.map(s => (s || "").toLowerCase());

  // 24-hour shift covers all hours
  if (docShiftsLower.some(s => s.includes("24") || s.includes("يوم كامل") || s.includes("full"))) return true;

  for (const active of activeShifts) {
    const activeLower = active.toLowerCase();
    if (activeLower.includes("morning")) {
      if (docShiftsLower.some(s => s.includes("morning") || s.includes("صباح") || s.includes("مورنينج"))) return true;
    }
    if (activeLower.includes("long")) {
      if (docShiftsLower.some(s => s.includes("long") || s.includes("لونج"))) return true;
    }
    if (activeLower.includes("evening")) {
      if (docShiftsLower.some(s => s.includes("evening") || s.includes("eve") || s.includes("مساء") || s.includes("ايڤينينج"))) return true;
    }
    if (activeLower.includes("night")) {
      if (docShiftsLower.some(s => s.includes("night") || s.includes("ليل") || s.includes("نايت"))) return true;
    }
  }

  return false;
}

/**
 * Normalizes Egyptian local phone number into WhatsApp international format
 * Example: "01001234567" -> "201001234567"
 */
export function toWhatsAppPhone(phone?: string): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) {
    return "20" + digits.slice(1);
  }
  if (digits.startsWith("20")) {
    return digits;
  }
  if (digits.length === 10 && digits.startsWith("1")) {
    return "20" + digits;
  }
  return digits;
}

/**
 * Formats the alert message strictly matching user requirements
 */
export function formatDoctorCallAlert(params: {
  doctors: DispatchedDoctorInfo[];
  specialty: string;
  room: string;
  patientName?: string;
  patientBarcode?: string;
  notes?: string;
  isOffShiftCoverage?: boolean;
}): string {
  const { doctors, specialty, room, patientName, patientBarcode, notes, isOffShiftCoverage } = params;
  const coverageNote = isOffShiftCoverage ? ` _(On-duty coverage)_` : "";
  const cleanPatientName =
    patientName && patientName.trim() && patientName.trim().toLowerCase() !== "n/a"
      ? patientName.trim()
      : "";
  const cleanMrn =
    patientBarcode && patientBarcode.trim() && patientBarcode.trim().toLowerCase() !== "n/a"
      ? patientBarcode.trim()
      : "";
  const patientLine = cleanPatientName ? `👤 *Patient:* ${cleanPatientName}\n` : "";
  const mrnLine = cleanMrn ? `🆔 *MRN:* ${cleanMrn}\n` : "";
  const notesLine = notes ? `📝 *Notes:* ${notes}\n` : "";

  if (doctors.length === 1) {
    const doc = doctors[0];
    const mentionTag = doc.waPhone ? `@${doc.waPhone}` : "";
    const phoneDisplay = doc.phone || "N/A";

    return (
      `🚨 *INPATIENT DOCTOR CALL* 🚨\n` +
      `👨‍⚕️ Dr. ${mentionTag} *${doc.name}*${coverageNote}\n\n` +
      `📍 *Location:* Room *${room}*\n` +
      `🩺 *Specialty:* ${specialty}\n` +
      patientLine +
      mrnLine +
      `📞 *Phone:* ${phoneDisplay}\n` +
      notesLine + `\n` +
      `⚡ _Please attend to the patient promptly._`
    );
  }

  // Multiple doctors on duty
  const mentionsLine = doctors.map(d => `Dr. ${d.waPhone ? `@${d.waPhone}` : ""} *${d.name}*`).join(" & ");
  const phonesLine = doctors.map(d => d.phone || "N/A").join(", ");

  return (
    `🚨 *INPATIENT DOCTOR CALL* 🚨\n` +
    `👨‍⚕️ ${mentionsLine}${coverageNote}\n\n` +
    `📍 *Location:* Room *${room}*\n` +
    `🩺 *Specialty:* ${specialty}\n` +
    patientLine +
    mrnLine +
    `📞 *Phones:* ${phonesLine}\n` +
    notesLine + `\n` +
    `⚡ _Please attend to the patient promptly._`
  );
}

/**
 * Helper to get current Cairo date string (YYYY-MM-DD)
 */
export function getCairoDateString(date: Date = new Date()): string {
  return date.toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
}

// =========================================================================
// AUTOMATION PAUSE & STATE MANAGEMENT
// =========================================================================

const SETTINGS_FILE = path.join(DATA_DIR, "call_automation_settings.json");
let isPausedMemory = false;

// Initialize from disk if available
try {
  if (fs.existsSync(SETTINGS_FILE)) {
    const raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (typeof parsed.paused === "boolean") {
      isPausedMemory = parsed.paused;
    }
  }
} catch (_) {}

export function isAutomationPaused(): boolean {
  return isPausedMemory;
}

export function setAutomationPaused(paused: boolean): boolean {
  isPausedMemory = paused;
  try {
    ensureDataFile();
    fs.writeFileSync(
      SETTINGS_FILE,
      JSON.stringify({ paused: isPausedMemory, updatedAt: new Date().toISOString() }, null, 2),
      "utf-8"
    );
  } catch (err) {
    console.warn("[DoctorCall] Error saving automation settings to disk:", err);
  }
  return isPausedMemory;
}

// =========================================================================
// LOCAL STORAGE & PERSISTENCE
// =========================================================================

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
  }
  if (!fs.existsSync(DOCTOR_CALLS_FILE)) {
    try { fs.writeFileSync(DOCTOR_CALLS_FILE, JSON.stringify([], null, 2), "utf-8"); } catch (_) {}
  }
}

export function readDoctorCallsLocal(): DoctorCallRecord[] {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(DOCTOR_CALLS_FILE, "utf-8");
    return JSON.parse(raw) || [];
  } catch (err) {
    console.error("[DoctorCalls] Error reading local calls file:", err);
    return [];
  }
}

export function writeDoctorCallsLocal(calls: DoctorCallRecord[]) {
  ensureDataFile();
  try {
    fs.writeFileSync(DOCTOR_CALLS_FILE, JSON.stringify(calls, null, 2), "utf-8");
  } catch (err) {
    console.error("[DoctorCalls] Error writing local calls file:", err);
  }
}

export async function saveDoctorCallRecord(record: DoctorCallRecord): Promise<void> {
  // 1. Local storage first
  const localCalls = readDoctorCallsLocal();
  const existingIdx = localCalls.findIndex(c => c.id === record.id);
  if (existingIdx >= 0) {
    localCalls[existingIdx] = record;
  } else {
    localCalls.unshift(record); // newest first
  }
  writeDoctorCallsLocal(localCalls);

  // 2. Supabase Cloud persistence
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from("doctor_calls").upsert({
        id: record.id,
        call_date: record.callDate,
        created_at: record.createdAt,
        room: record.room,
        department: record.department,
        raw_department: record.rawDepartment,
        patient_name: record.patientName,
        patient_barcode: record.patientBarcode,
        admitting_physician: record.admittingPhysician,
        caller_name: record.callerName,
        dispatched_doctors: record.dispatchedDoctors,
        status: record.status,
        raw_message: record.rawMessage
      });
      if (error) {
        console.warn("[DoctorCalls] Supabase upsert error:", error.message);
      }
    } catch (err: any) {
      console.warn("[DoctorCalls] Supabase write failed, retained locally:", err.message);
    }
  }
}

let repairedCorruptedOnce = false;

/**
 * Automatically repairs corrupted call records where callDate was stored as 2026-01-10 or 2026-01-11
 * due to the ambiguous MM/DD vs DD/MM parsing bug on November 1st, 2026.
 */
export async function repairCorruptedCallRecord(record: DoctorCallRecord): Promise<boolean> {
  if (!record) return false;
  const isCorruptedJan = /^2026-01-(01|10|11|12)/.test(record.callDate || "");
  const createdMonth = (record.createdAt || "").slice(0, 7);
  if (isCorruptedJan && (createdMonth === "2026-10" || createdMonth === "2026-11")) {
    const refDate = record.createdAt ? new Date(record.createdAt) : new Date();
    const validRef = isNaN(refDate.getTime()) ? new Date() : refDate;
    let repairedDate: string | undefined;

    if (record.rawMessage) {
      const parsed = parseDoctorCallMessage(record.rawMessage);
      if (parsed?.callDate) {
        repairedDate = resolveHospitalDutyDate(parsed.callDate, validRef);
      }
    }
    if (!repairedDate) {
      repairedDate = getHospitalDutyDate(validRef);
    }

    if (repairedDate && repairedDate !== record.callDate) {
      console.log(`[DoctorCalls Self-Healing] Auto-repaired corrupted call date for ${record.id}: ${record.callDate} -> ${repairedDate}`);
      record.callDate = repairedDate;
      await saveDoctorCallRecord(record);
      return true;
    }
  }
  return false;
}

export async function runCorruptedCallDatesRepair(): Promise<number> {
  const supabase = getSupabase();
  let repairedCount = 0;

  // 1. Repair in Supabase
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("doctor_calls")
        .select("*")
        .in("call_date", ["2026-01-10", "2026-01-11"])
        .gte("created_at", "2026-10-30T00:00:00Z");

      if (!error && Array.isArray(data) && data.length > 0) {
        for (const row of data) {
          const rec: DoctorCallRecord = {
            id: row.id,
            callDate: row.call_date,
            createdAt: row.created_at,
            room: row.room,
            department: row.department,
            rawDepartment: row.raw_department,
            patientName: row.patient_name,
            patientBarcode: row.patient_barcode,
            admittingPhysician: row.admitting_physician,
            callerName: row.caller_name,
            dispatchedDoctors: row.dispatched_doctors || [],
            status: row.status,
            rawMessage: row.raw_message
          };
          const didRepair = await repairCorruptedCallRecord(rec);
          if (didRepair) repairedCount++;
        }
      }
    } catch (err: any) {
      console.warn("[DoctorCalls] Error during Supabase corrupted dates repair:", err.message);
    }
  }

  // 2. Repair in local storage
  try {
    const localCalls = readDoctorCallsLocal();
    let localChanged = false;
    for (const rec of localCalls) {
      const isCorrupted = /^2026-01-(10|11)/.test(rec.callDate || "");
      const createdMonth = (rec.createdAt || "").slice(0, 7);
      if (isCorrupted && (createdMonth === "2026-10" || createdMonth === "2026-11")) {
        const refDate = rec.createdAt ? new Date(rec.createdAt) : new Date();
        const validRef = isNaN(refDate.getTime()) ? new Date() : refDate;
        let repairedDate: string | undefined;
        if (rec.rawMessage) {
          const parsed = parseDoctorCallMessage(rec.rawMessage);
          if (parsed?.callDate) {
            repairedDate = resolveHospitalDutyDate(parsed.callDate, validRef);
          }
        }
        if (!repairedDate) {
          repairedDate = getHospitalDutyDate(validRef);
        }
        if (repairedDate && repairedDate !== rec.callDate) {
          console.log(`[DoctorCalls Self-Healing] Auto-repaired local call date for ${rec.id}: ${rec.callDate} -> ${repairedDate}`);
          rec.callDate = repairedDate;
          localChanged = true;
          repairedCount++;
        }
      }
    }
    if (localChanged) {
      writeDoctorCallsLocal(localCalls);
    }
  } catch (_) {}

  return repairedCount;
}

function mapRowToDoctorCallRecord(row: any): DoctorCallRecord {
  return {
    id: row.id,
    callDate: row.call_date,
    createdAt: row.created_at,
    room: row.room,
    department: row.department,
    rawDepartment: row.raw_department,
    patientName: row.patient_name,
    patientBarcode: row.patient_barcode,
    admittingPhysician: row.admitting_physician,
    callerName: row.caller_name,
    dispatchedDoctors: row.dispatched_doctors || [],
    status: row.status,
    rawMessage: row.raw_message
  };
}

/**
 * Fetches a single doctor call record by its primary key ID without scanning the whole table.
 */
export async function getDoctorCallRecordById(callId: string): Promise<DoctorCallRecord | null> {
  if (!callId) return null;
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("doctor_calls")
        .select("*")
        .eq("id", callId)
        .maybeSingle();
      if (!error && data) {
        return mapRowToDoctorCallRecord(data);
      }
    } catch (err: any) {
      console.warn(`[DoctorCalls] Supabase lookup for ${callId} failed, checking local:`, err.message);
    }
  }
  const localCalls = readDoctorCallsLocal();
  return localCalls.find(c => c.id === callId) || null;
}

/**
 * Lightweight deduplication check against Supabase that queries ONLY the candidate IDs (`id` column only)
 * instead of downloading the entire `doctor_calls` table on every 15-second journal poll.
 */
export async function checkPersistedCallIds(
  candidateCallIds: string[],
  options?: { skipInMemoryCache?: boolean; throwOnError?: boolean }
): Promise<Set<string>> {
  const persisted = new Set<string>();
  if (!candidateCallIds || candidateCallIds.length === 0) return persisted;

  // 1. Check in-memory and local file first
  const localCalls = readDoctorCallsLocal();
  const localIdSet = new Set(localCalls.map(c => c.id));
  const remainingToQuery: string[] = [];

  for (const cid of candidateCallIds) {
    const rawMsgId = cid.startsWith("call_msg_") ? cid.slice("call_msg_".length) : cid;
    if ((!options?.skipInMemoryCache && hasProcessedMessageId(rawMsgId)) || localIdSet.has(cid)) {
      persisted.add(cid);
      markMessageIdProcessed(rawMsgId);
    } else {
      remainingToQuery.push(cid);
    }
  }

  if (remainingToQuery.length === 0) {
    return persisted;
  }

  // 2. Query Supabase for only the unseen candidate IDs (returns ~40 bytes per match instead of ~800 KB full table)
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("doctor_calls")
        .select("id")
        .in("id", remainingToQuery);
      if (error) {
        console.warn("[DoctorCalls] Lightweight ID deduplication query error:", error.message);
        if (options?.throwOnError) {
          throw new Error(error.message);
        }
      } else if (Array.isArray(data)) {
        for (const row of data) {
          if (row && row.id) {
            persisted.add(row.id);
            if (row.id.startsWith("call_msg_")) {
              markMessageIdProcessed(row.id.slice("call_msg_".length));
            }
          }
        }
      }
    } catch (err: any) {
      console.warn("[DoctorCalls] Lightweight ID deduplication query failed:", err.message);
      if (options?.throwOnError) {
        throw err;
      }
    }
  }

  return persisted;
}

/**
 * Checks whether an identical DoctorCall (same duty date, room, specialty, patient/MRN/notes)
 * was already recorded within the last 10 minutes — blocks duplicate dispatches even when
 * Green-API / Telegram assigns a different idMessage.
 */
async function checkRecentDuplicateCallContent(params: {
  fingerprint: string;
  callDate: string;
  excludeCallId: string;
}): Promise<{ isDuplicate: boolean; matchedCallId?: string; dbError?: string }> {
  const { fingerprint, callDate, excludeCallId } = params;
  if (!fingerprint) return { isDuplicate: false };

  if (hasRecentCallFingerprint(fingerprint)) {
    return { isDuplicate: true, matchedCallId: "in_memory_fingerprint" };
  }

  const supabase = getSupabase();
  if (!supabase) {
    return { isDuplicate: false };
  }

  try {
    const cutoffIso = new Date(Date.now() - CONTENT_DEDUPE_WINDOW_MS).toISOString();
    const { data, error } = await supabase
      .from("doctor_calls")
      .select("id, call_date, room, department, patient_barcode, patient_name, raw_message, status, created_at")
      .eq("call_date", callDate)
      .gte("created_at", cutoffIso)
      .in("status", ["processing", "dispatched"])
      .limit(25);

    if (error) {
      console.warn("[DoctorCalls] Recent content deduplication query error:", error.message);
      return { isDuplicate: false, dbError: error.message };
    }

    if (Array.isArray(data)) {
      for (const row of data) {
        if (!row || !row.id || row.id === excludeCallId) continue;
        const parsedExisting = row.raw_message ? parseDoctorCallMessage(row.raw_message) : null;
        const rowFp = buildDoctorCallFingerprint({
          callDate: row.call_date || callDate,
          department: row.department || parsedExisting?.canonicalDepartment || "",
          room: row.room || parsedExisting?.room || "",
          patientBarcode: row.patient_barcode || parsedExisting?.patientBarcode || "",
          patientName: row.patient_name || parsedExisting?.patientName || "",
          notes: parsedExisting?.notes || "",
          rawMessage: row.raw_message || ""
        });
        if (rowFp === fingerprint) {
          markCallFingerprintProcessed(fingerprint);
          return { isDuplicate: true, matchedCallId: row.id };
        }
      }
    }
  } catch (err: any) {
    console.warn("[DoctorCalls] Recent content deduplication query threw:", err?.message || err);
    return { isDuplicate: false, dbError: err?.message || String(err) };
  }

  return { isDuplicate: false };
}

/**
 * Atomically claims a DoctorCall primary key in Supabase via INSERT (not UPSERT) BEFORE sending
 * any WhatsApp message. PostgreSQL's PRIMARY KEY constraint guarantees that across concurrent
 * Vercel serverless instances, only one runner can win the claim; losers get code 23505 and abort.
 */
async function claimDoctorCallInDatabase(params: {
  callId: string;
  callDate: string;
  createdAt: string;
  parsed: ParsedDoctorCall;
}): Promise<{ claimed: boolean; reason?: "already_claimed" | "db_error"; error?: string }> {
  const supabase = getSupabase();
  if (!supabase) {
    return { claimed: true };
  }

  try {
    const { error } = await supabase.from("doctor_calls").insert({
      id: params.callId,
      call_date: params.callDate,
      created_at: params.createdAt,
      room: params.parsed.room,
      department: params.parsed.canonicalDepartment,
      raw_department: params.parsed.departmentRaw,
      patient_name: params.parsed.patientName || "N/A",
      patient_barcode: params.parsed.patientBarcode || "N/A",
      admitting_physician: params.parsed.admittingPhysician || "N/A",
      caller_name: params.parsed.callerName || "N/A",
      dispatched_doctors: [],
      status: "processing",
      raw_message: params.parsed.rawMessage
    });

    if (error) {
      const errCode = String((error as any).code || "");
      const errMsg = String(error.message || "");
      if (errCode === "23505" || /duplicate key|already exists/i.test(errMsg)) {
        return { claimed: false, reason: "already_claimed" };
      }
      console.warn(`[DoctorCalls] Atomic claim INSERT failed for ${params.callId}:`, errMsg);
      return { claimed: false, reason: "db_error", error: errMsg };
    }

    return { claimed: true };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    console.warn(`[DoctorCalls] Atomic claim INSERT threw for ${params.callId}:`, errMsg);
    return { claimed: false, reason: "db_error", error: errMsg };
  }
}

export async function getDoctorCallRecords(filter?: {
  date?: string;
  department?: string;
  status?: string;
  search?: string;
}): Promise<DoctorCallRecord[]> {
  // Proactively repair corrupted dates once per local process lifecycle (skip full-table scan on serverless cold starts)
  if (!repairedCorruptedOnce && !process.env.VERCEL) {
    repairedCorruptedOnce = true;
    await runCorruptedCallDatesRepair().catch(() => 0);
  }

  const supabase = getSupabase();
  let calls: DoctorCallRecord[] = [];

  if (supabase) {
    try {
      const data = await fetchAllRowsFromSupabase("doctor_calls", (q) => {
        let query = q.order("created_at", { ascending: false });
        if (filter?.date) {
          query = query.eq("call_date", filter.date);
        }
        if (filter?.department && filter.department !== "All") {
          query = query.eq("department", filter.department);
        }
        if (filter?.status && filter.status !== "All") {
          query = query.eq("status", filter.status);
        }
        return query;
      });
      if (Array.isArray(data)) {
        calls = data.map(mapRowToDoctorCallRecord);
      }
    } catch (err: any) {
      console.warn("[DoctorCalls] Supabase query failed, falling back to local:", err.message);
    }
  }

  // Fallback to local if empty or Supabase not reachable
  if (calls.length === 0) {
    calls = readDoctorCallsLocal();
    if (filter?.date) {
      calls = calls.filter(c => c.callDate === filter.date);
    }
    if (filter?.department && filter.department !== "All") {
      calls = calls.filter(c => c.department.toLowerCase() === filter.department!.toLowerCase());
    }
    if (filter?.status && filter.status !== "All") {
      calls = calls.filter(c => c.status === filter.status);
    }
  }

  if (filter?.search) {
    const s = filter.search.toLowerCase().trim();
    calls = calls.filter(c =>
      c.room.toLowerCase().includes(s) ||
      c.patientName.toLowerCase().includes(s) ||
      c.patientBarcode.toLowerCase().includes(s) ||
      c.admittingPhysician.toLowerCase().includes(s) ||
      c.dispatchedDoctors.some(d => d.name.toLowerCase().includes(s) || (d.phone && d.phone.includes(s)))
    );
  }

  return calls;
}

// =========================================================================
// GREEN-API REST DISPATCH & SETTINGS
// =========================================================================

/**
 * Strictly resolves the dedicated outbound Green-API sender instance credentials.
 * Never falls back to the inbound listener credentials (GREEN_API_ID_INSTANCE / GREEN_API_API_TOKEN_INSTANCE).
 */
export function getGreenApiSenderCredentials(): {
  idInstance: string;
  apiTokenInstance: string;
} {
  return {
    idInstance: process.env.GREEN_API_SENDER_ID_INSTANCE?.trim() || "",
    apiTokenInstance: process.env.GREEN_API_SENDER_API_TOKEN_INSTANCE?.trim() || ""
  };
}

/**
 * Strictly resolves the target WhatsApp group ID for Doctor Call alerts.
 * Never falls back to legacy WHATSAPP_DOCTORS_TARGET_GROUP_ID or WHATSAPP_GROUP_ID.
 */
export function getDoctorCallTargetGroupId(): string {
  return process.env.WHATSAPP_DOCTOR_CALL_GROUP_ID?.trim() || "";
}

/**
 * Returns all configured outbound target group IDs (Doctor Call + Elite Buzz)
 * in normalized lowercase form for inbound webhook/journal loop prevention.
 */
export function getAllOutboundTargetGroupIds(): string[] {
  const rawValues = [
    process.env.WHATSAPP_DOCTOR_CALL_GROUP_ID?.trim() || "",
    process.env.WHATSAPP_ELITE_BUZZ_GROUP_ID?.trim() || ""
  ];
  const ids = new Set<string>();
  for (const raw of rawValues) {
    if (!raw) continue;
    for (const part of raw.split(/[,;\s]+/)) {
      const cleaned = part.trim().toLowerCase().replace(/['"]/g, "");
      if (!cleaned) continue;
      ids.add(cleaned.includes("@") ? cleaned : `${cleaned}@g.us`);
    }
  }
  return Array.from(ids);
}

export async function sendGreenApiTextMessage(params: {
  chatId: string;
  message: string;
}): Promise<{ success: boolean; idMessage?: string; error?: string }> {
  const { idInstance, apiTokenInstance } = getGreenApiSenderCredentials();

  if (!idInstance || !apiTokenInstance) {
    return {
      success: false,
      error:
        "Green-API sender credentials missing from environment variables. Please set GREEN_API_SENDER_ID_INSTANCE and GREEN_API_SENDER_API_TOKEN_INSTANCE."
    };
  }

  let targetChatId = (params.chatId || "").trim();
  if (targetChatId && !targetChatId.includes("@")) {
    targetChatId = `${targetChatId}@g.us`;
  }

  const url = `https://api.green-api.com/waInstance${idInstance}/sendMessage/${apiTokenInstance}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: targetChatId,
        message: params.message
      })
    });

    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { success: false, error: typeof data === "object" ? JSON.stringify(data) : String(data) };
    }

    return { success: true, idMessage: data?.idMessage };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Sends a doctor alert through the WhatsApp gateway when it is switched on and ready, otherwise through Green-API.
 * An alert the gateway accepts but does not confirm within 60 seconds is sent by runGatewayBackup.
 */
export async function sendDoctorAlert(params: {
  chatId: string;
  message: string;
  /** Unique per alert: the gateway sends the same ID only once. */
  callId: string;
  isTest?: boolean;
}): Promise<{ success: boolean; idMessage?: string; error?: string }> {
  const { chatId, message, callId, isTest = false } = params;
  const mode = getGatewayMode();
  const toTestGroup = isTest && mode === "test";
  if (mode === "live" || toTestGroup) {
    const group = toTestGroup ? getGatewayTestGroup() : getGatewayDoctorGroup();
    const alertId = await putInGatewayMailbox({ callId, group, message });
    if (alertId) return { success: true, idMessage: `gateway:${alertId}` };
    // A trial must not reach the doctors.
    if (toTestGroup) return { success: false, error: "The WhatsApp gateway is not ready." };
    console.warn(`[Gateway] Not ready, sending ${callId} through Green-API`);
  }
  return sendGreenApiTextMessage({ chatId, message });
}

/**
 * Reads instance webhook settings directly from Green-API
 */
export async function getGreenApiSettings(): Promise<{
  success: boolean;
  settings?: {
    webhookUrl?: string;
    incomingWebhook?: string;
    incomingBlockWebhook?: string;
    stateWebhook?: string;
    outgoingWebhook?: string;
    outgoingMessageWebhook?: string;
    outgoingAPIMessageWebhook?: string;
  };
  error?: string;
}> {
  const idInstance = process.env.GREEN_API_ID_INSTANCE?.trim();
  const apiTokenInstance = process.env.GREEN_API_API_TOKEN_INSTANCE?.trim();

  if (!idInstance || !apiTokenInstance) {
    return { success: false, error: "Missing Green-API credentials" };
  }

  try {
    const url = `https://api.green-api.com/waInstance${idInstance}/getSettings/${apiTokenInstance}`;
    const res = await fetch(url);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, error: data?.message || "Failed to fetch Green-API settings" };
    }
    return { success: true, settings: data };
  } catch (err: any) {
    return { success: false, error: err?.message || "Network error fetching Green-API settings" };
  }
}

/**
 * Auto-registers the Webhook URL in Green-API with incoming, outgoing, and state webhooks enabled
 */
export async function setGreenApiWebhookUrl(webhookUrl: string): Promise<{
  success: boolean;
  message: string;
}> {
  const idInstance = process.env.GREEN_API_ID_INSTANCE?.trim();
  const apiTokenInstance = process.env.GREEN_API_API_TOKEN_INSTANCE?.trim();

  if (!idInstance || !apiTokenInstance) {
    return { success: false, message: "Missing Green-API credentials in environment variables." };
  }

  const cleanUrl = webhookUrl.trim();
  if (!cleanUrl || !cleanUrl.startsWith("http")) {
    return { success: false, message: "Invalid Webhook URL. Must begin with https:// or http://" };
  }

  try {
    const url = `https://api.green-api.com/waInstance${idInstance}/setSettings/${apiTokenInstance}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        webhookUrl: cleanUrl,
        incomingWebhook: "yes",
        incomingBlockWebhook: "yes",
        outgoingWebhook: "no",
        outgoingMessageWebhook: "yes",
        outgoingAPIMessageWebhook: "no",
        stateWebhook: "no"
      })
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || data?.saveSettings !== true) {
      return {
        success: false,
        message: data?.message || `Failed to update Green-API settings: ${JSON.stringify(data)}`
      };
    }

    return {
      success: true,
      message: `Webhook URL successfully set to "${cleanUrl}" in Green-API with incoming and outgoing webhooks enabled!`
    };
  } catch (err: any) {
    return { success: false, message: err?.message || "Failed to set Green-API webhook" };
  }
}

/**
 * Checks Green-API connection state and configuration parameters
 */
export async function checkWhatsAppAutomationStatus(): Promise<{
  configured: boolean;
  hasInstanceId: boolean;
  hasToken: boolean;
  hasSenderInstanceId: boolean;
  hasSenderToken: boolean;
  senderStateInstance: string;
  sourceGroup: string;
  targetGroup: string;
  stateInstance: string;
  isPaused: boolean;
  statusMessage: string;
  greenApiWebhookUrl?: string;
  incomingWebhookEnabled?: boolean;
  outgoingMessageWebhookEnabled?: boolean;
  supabaseTableStatus?: "ready" | "missing_table" | "error" | "not_configured";
  supabaseErrorMessage?: string;
}> {
  const idInstance = process.env.GREEN_API_ID_INSTANCE?.trim() || "";
  const apiTokenInstance = process.env.GREEN_API_API_TOKEN_INSTANCE?.trim() || "";
  const { idInstance: senderIdInstance, apiTokenInstance: senderApiTokenInstance } = getGreenApiSenderCredentials();
  const sourceGroup = process.env.WHATSAPP_CALLS_SOURCE_GROUP_ID?.trim() || "";
  const targetGroup = getDoctorCallTargetGroupId();

  const hasInstanceId = Boolean(idInstance);
  const hasToken = Boolean(apiTokenInstance);
  const hasSenderInstanceId = Boolean(senderIdInstance);
  const hasSenderToken = Boolean(senderApiTokenInstance);
  const isPaused = isAutomationPaused();

  let supabaseTableStatus: "ready" | "missing_table" | "error" | "not_configured" = "not_configured";
  let supabaseErrorMessage = "";
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from("doctor_calls").select("id").limit(1);
      if (error) {
        if (error.message?.includes("does not exist") || error.code === "42P01") {
          supabaseTableStatus = "missing_table";
          supabaseErrorMessage = 'Table "public.doctor_calls" does not exist in Supabase database. Please execute scripts/supabase-schema.sql in the Supabase SQL Editor.';
        } else {
          supabaseTableStatus = "error";
          supabaseErrorMessage = error.message;
        }
      } else {
        supabaseTableStatus = "ready";
      }
    } catch (err: any) {
      supabaseTableStatus = "error";
      supabaseErrorMessage = err.message || String(err);
    }
  }

  if (!hasInstanceId || !hasToken) {
    return {
      configured: false,
      hasInstanceId,
      hasToken,
      hasSenderInstanceId,
      hasSenderToken,
      senderStateInstance: hasSenderInstanceId && hasSenderToken ? "unchecked" : "missing_credentials",
      sourceGroup,
      targetGroup,
      stateInstance: "missing_credentials",
      isPaused,
      statusMessage: "Green-API listener instance ID or API token missing in environment variables.",
      supabaseTableStatus,
      supabaseErrorMessage
    };
  }

  let stateInstance = "unknown";
  try {
    const url = `https://api.green-api.com/waInstance${idInstance}/getStateInstance/${apiTokenInstance}`;
    const res = await fetch(url);
    const data: any = await res.json().catch(() => ({}));
    stateInstance = data?.stateInstance || "unknown";
  } catch (err: any) {
    stateInstance = `error: ${err?.message || "network error"}`;
  }

  let senderStateInstance = "missing_credentials";
  if (hasSenderInstanceId && hasSenderToken) {
    if (senderIdInstance === idInstance && senderApiTokenInstance === apiTokenInstance) {
      // Reuse already-fetched state to avoid hitting Green-API's 1 req/sec rate limit (HTTP 429) on the same instance
      senderStateInstance = stateInstance;
    } else {
      try {
        const senderUrl = `https://api.green-api.com/waInstance${senderIdInstance}/getStateInstance/${senderApiTokenInstance}`;
        let senderRes = await fetch(senderUrl);
        if (senderRes.status === 429 && !(process.env.NODE_ENV === "test" || Boolean(process.env.VITEST))) {
          await new Promise(resolve => setTimeout(resolve, 1100));
          senderRes = await fetch(senderUrl);
        }
        const senderData: any = await senderRes.json().catch(() => ({}));
        if (senderData?.stateInstance) {
          senderStateInstance = senderData.stateInstance;
        } else if (!senderRes.ok) {
          senderStateInstance = `http_${senderRes.status}`;
        } else {
          senderStateInstance = "unknown";
        }
      } catch (err: any) {
        senderStateInstance = `error: ${err?.message || "network error"}`;
      }
    }
  }

  let greenApiWebhookUrl: string | undefined;
  let incomingWebhookEnabled: boolean | undefined;
  let outgoingMessageWebhookEnabled: boolean | undefined;

  const settingsRes = await getGreenApiSettings();
  let incomingBlockWebhookEnabled: boolean | undefined;
  if (settingsRes.success && settingsRes.settings) {
    greenApiWebhookUrl = settingsRes.settings.webhookUrl || "";
    incomingWebhookEnabled = settingsRes.settings.incomingWebhook === "yes";
    outgoingMessageWebhookEnabled = settingsRes.settings.outgoingMessageWebhook === "yes";
    incomingBlockWebhookEnabled = settingsRes.settings.incomingBlockWebhook === "yes";
  }

  const isConnected = stateInstance === "authorized";
  const isTestEnv = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

  if (
    isConnected &&
    !isTestEnv &&
    settingsRes.success &&
    (!greenApiWebhookUrl || !incomingWebhookEnabled || !incomingBlockWebhookEnabled)
  ) {
    const defaultWebhookUrl =
      greenApiWebhookUrl ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/api/whatsapp/webhook`
        : "https://elite-doctor-checkin-rev.vercel.app/api/whatsapp/webhook");
    const autoSetRes = await setGreenApiWebhookUrl(defaultWebhookUrl).catch(() => ({ success: false }));
    if (autoSetRes.success) {
      greenApiWebhookUrl = defaultWebhookUrl;
      incomingWebhookEnabled = true;
      outgoingMessageWebhookEnabled = true;
      incomingBlockWebhookEnabled = true;
    }
  }

  const isSenderConnected = senderStateInstance === "authorized";
  const configured = isConnected && isSenderConnected && Boolean(targetGroup);

  let statusMessage = "";
  if (!isConnected) {
    statusMessage = `WhatsApp listener is not connected (state: ${stateInstance}). Scan QR code in Green-API console.`;
  } else if (!hasSenderInstanceId || !hasSenderToken) {
    statusMessage =
      "WhatsApp listener is connected, but dedicated sender credentials (GREEN_API_SENDER_ID_INSTANCE / GREEN_API_SENDER_API_TOKEN_INSTANCE) are missing.";
  } else if (!isSenderConnected) {
    statusMessage = `WhatsApp sender instance is not connected (state: ${senderStateInstance}). Scan QR code for the sender instance in Green-API console.`;
  } else if (!targetGroup) {
    statusMessage = "Target WhatsApp group ID (WHATSAPP_DOCTOR_CALL_GROUP_ID) is missing in environment variables.";
  } else if (!greenApiWebhookUrl) {
    statusMessage = "WhatsApp is authorized, but Green-API Webhook URL is not set. Use 'Auto-Set Webhook' to activate.";
  } else if (incomingWebhookEnabled !== true) {
    statusMessage = "WhatsApp is authorized, but 'incomingWebhook' is disabled in Green-API. Enable it via 'Auto-Set Webhook'.";
  } else if (supabaseTableStatus === "missing_table") {
    statusMessage = "WhatsApp is authorized, but Supabase table 'doctor_calls' is missing. Please create it using scripts/supabase-schema.sql.";
  } else {
    statusMessage = `WhatsApp listener (${stateInstance}) & sender (${senderStateInstance}) authorized • Webhook active • Target Group Set.`;
  }

  return {
    configured,
    hasInstanceId,
    hasToken,
    hasSenderInstanceId,
    hasSenderToken,
    senderStateInstance,
    sourceGroup,
    targetGroup,
    stateInstance,
    isPaused,
    statusMessage,
    greenApiWebhookUrl,
    incomingWebhookEnabled,
    outgoingMessageWebhookEnabled,
    supabaseTableStatus,
    supabaseErrorMessage
  };
}

/**
 * Sends an instant test WhatsApp message to the target doctors group
 */
export async function sendTestDoctorCallAlert(): Promise<{
  success: boolean;
  message: string;
  idMessage?: string;
}> {
  const targetGroupId = getDoctorCallTargetGroupId();
  if (!targetGroupId) {
    return {
      success: false,
      message: "Target WhatsApp group ID (WHATSAPP_DOCTOR_CALL_GROUP_ID) is not configured in environment variables."
    };
  }

  const testAlertText =
    `🧪 *TEST DOCTOR CALL ALERT* 🧪\n` +
    `👨‍⚕️ *Elite Hospital Systems Check*\n\n` +
    `📍 *Location:* Room *TEST-101*\n` +
    `🩺 *Specialty:* Testing & Diagnostics\n` +
    `📞 *Status:* Operational\n\n` +
    `⚡ _This is a verified test dispatch confirming WhatsApp automation is working correctly._`;

  const dispatchRes = await sendDoctorAlert({
    chatId: targetGroupId,
    message: testAlertText,
    callId: `test_${Date.now()}`,
    isTest: true
  });

  if (!dispatchRes.success) {
    return {
      success: false,
      message: `Failed to deliver test message: ${dispatchRes.error}`
    };
  }

  return {
    success: true,
    message: `Test message delivered successfully to WhatsApp group! (Message ID: ${dispatchRes.idMessage})`,
    idMessage: dispatchRes.idMessage
  };
}

// =========================================================================
// PIPELINE WORKFLOW (WEBHOOK INGESTION & DISPATCH)
// =========================================================================

let lastOpportunisticJournalPollMs = 0;
let lastQuotaRecoveryMs = 0;
const QUOTA_RECOVERY_COOLDOWN_MS = 5000;
let inFlightPollPromise: Promise<{
  polledCount: number;
  handledCount: number;
  results: any[];
}> | null = null;

/**
 * Piggybacks a throttled Green-API Journal API check onto any incoming webhook heartbeat or API request
 * so messages from quota-restricted source groups are ingested even when no browser is open.
 */
export async function runOpportunisticJournalPoll(
  getActiveCheckins: (callDate?: string) => Promise<any[]>,
  minIntervalMs: number = 60000
): Promise<DoctorCallRecord | undefined> {
  if (!process.env.GREEN_API_ID_INSTANCE?.trim() || !process.env.GREEN_API_API_TOKEN_INSTANCE?.trim()) {
    return undefined;
  }
  const nowMs = Date.now();
  if (nowMs - lastOpportunisticJournalPollMs < minIntervalMs) {
    return undefined;
  }
  lastOpportunisticJournalPollMs = nowMs;
  try {
    const pollRes = await pollGreenApiNotifications({
      getActiveCheckins,
      maxCount: 3,
      skipQueueDrain: true,
      journalMinutes: 15,
      incomingOnly: true
    });
    const firstHandled = pollRes.results.find((r: any) => r.handled && r.callRecord);
    return firstHandled?.callRecord;
  } catch (err: any) {
    console.warn("[DoctorCall] Opportunistic journal poll error:", err.message);
    return undefined;
  }
}

export async function processDoctorCallWebhook(params: {
  rawBody: any;
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
  source?: "webhook" | "poll" | "simulation";
}): Promise<{
  handled: boolean;
  reason?: string;
  callRecord?: DoctorCallRecord;
}> {
  const { rawBody, getActiveCheckins, source = "webhook" } = params;

  if (!rawBody || typeof rawBody !== "object") {
    recordWebhookAuditLog({
      source,
      senderChatId: "unknown",
      typeWebhook: "invalid",
      textSnippet: "",
      handled: false,
      reason: "Empty or invalid request body"
    });
    return { handled: false, reason: "Empty or invalid body" };
  }

  // 1. Extract message ID and check deduplication
  const idMessage = rawBody.idMessage || rawBody.messageData?.idMessage || "";
  const senderChatId = (
    rawBody.senderData?.chatId ||
    rawBody.chatId ||
    rawBody.messageData?.chatId ||
    rawBody.chat ||
    rawBody.from ||
    rawBody.senderId ||
    rawBody.senderData?.sender ||
    rawBody.sender ||
    ""
  ).trim().toLowerCase();
  const senderName = rawBody.senderData?.senderName || rawBody.senderData?.chatName || rawBody.senderName || "";
  const typeWebhook = rawBody.typeWebhook || rawBody.typeMessage || rawBody.messageData?.typeMessage || "incomingMessage";

  // Non-message notifications (delivery/read receipts, authorization state changes): return immediately without sleeping/polling
  const nonMessageTypes = ["outgoingmessagestatus", "stateinstancechanged", "deviceinfo", "incomingcall", "outgoingcall"];
  if (nonMessageTypes.includes(typeWebhook.toLowerCase())) {
    return { handled: false, reason: `Ignored event notification: ${typeWebhook}` };
  }

  // Handle Green-API Developer Plan 'quotaExceeded' webhook by polling Journal API with fast, rate-limit-safe retries
  // (Uses incomingOnly + 15-min window + short backoff to stay well under Vercel timeouts and minimize Fluid Compute)
  if (typeWebhook.toLowerCase() === "quotaexceeded") {
    const blockedChats = Array.isArray(rawBody.quotaData?.correspondents)
      ? rawBody.quotaData.correspondents.join(", ")
      : "";
    const quotaReason =
      `Green-API quotaExceeded webhook received` +
      (blockedChats ? ` (active webhook chats: ${blockedChats})` : "") +
      ` — fetching source group messages via Journal API`;

    console.warn(`[DoctorCall] ⚠️ ${quotaReason}`);
    recordWebhookAuditLog({
      source,
      senderChatId: senderChatId || "quotaExceeded",
      senderName,
      typeWebhook,
      textSnippet: (rawBody.quotaData?.description || "3-chat developer plan webhook quota reached").slice(0, 120),
      handled: false,
      reason: quotaReason
    });

    if (source === "webhook") {
      const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
      const nowMs = Date.now();
      if (!isTestEnv && nowMs - lastQuotaRecoveryMs < QUOTA_RECOVERY_COOLDOWN_MS) {
        return {
          handled: false,
          reason: `${quotaReason} (skipped: quota recovery cooldown active)`
        };
      }
      lastQuotaRecoveryMs = nowMs;

      const retryDelaysMs = isTestEnv ? [0, 10] : [600, 1400];

      for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
        const delayMs = retryDelaysMs[attempt];
        if (delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        try {
          lastOpportunisticJournalPollMs = Date.now();
          const pollRes = await pollGreenApiNotifications({
            getActiveCheckins,
            maxCount: 5,
            skipQueueDrain: true,
            journalMinutes: 15,
            incomingOnly: true
          });
          const firstHandled = pollRes.results.find((r: any) => r.handled && r.callRecord);
          if (firstHandled) {
            return {
              handled: true,
              reason: `Recovered and dispatched via Green-API Journal API after quotaExceeded webhook (attempt ${attempt + 1})`,
              callRecord: firstHandled.callRecord
            };
          }
        } catch (err: any) {
          console.warn(`[DoctorCall] Journal recovery attempt ${attempt + 1} after quotaExceeded failed:`, err.message);
        }
      }
    }

    return { handled: false, reason: quotaReason };
  }

  // Extract raw text from all Green-API payload variations (flat payload, extended text, quoted, captions, buttons)
  const messageText =
    rawBody.messageData?.textMessageData?.textMessage ||
    rawBody.messageData?.extendedTextMessageData?.text ||
    rawBody.messageData?.extendedTextMessageData?.description ||
    rawBody.messageData?.editedMessageData?.textMessage ||
    rawBody.messageData?.fileMessageData?.caption ||
    rawBody.messageData?.imageMessageData?.caption ||
    rawBody.messageData?.caption ||
    rawBody.messageData?.quotedMessage?.textMessage ||
    rawBody.messageData?.quotedMessage?.text ||
    rawBody.messageData?.buttonsResponseMessageData?.selectedDisplayText ||
    rawBody.messageData?.listResponseMessageData?.title ||
    rawBody.messageData?.text ||
    rawBody.textMessage ||
    rawBody.text ||
    rawBody.caption ||
    rawBody.message ||
    "";

  const textSnippet = (messageText || "").slice(0, 120);

  if (idMessage && isDuplicateMessage(idMessage)) {
    recordWebhookAuditLog({
      source,
      senderChatId,
      senderName,
      typeWebhook,
      textSnippet,
      handled: false,
      reason: "Duplicate message ID (already processed within TTL)"
    });
    return { handled: false, reason: "Duplicate message ID (already processed within TTL)" };
  }

  // Candidate chat IDs associated with this message
  const candidateChatIds = [
    rawBody.senderData?.chatId,
    rawBody.chatId,
    rawBody.messageData?.chatId,
    rawBody.chat,
    rawBody.from,
    rawBody.senderId,
    rawBody.senderData?.sender,
    rawBody.sender,
    senderChatId
  ].filter(Boolean).map(s => String(s).trim().toLowerCase());

  // Prevent infinite loops: Never process messages originating from outbound target groups (Doctor Call / Elite Buzz)
  const outboundTargetGroupIds = getAllOutboundTargetGroupIds();
  if (outboundTargetGroupIds.length > 0) {
    const isFromTargetGroup = candidateChatIds.some(cid => {
      const cleanCid = cid.replace(/@(g|c)\.us$/i, "");
      return outboundTargetGroupIds.some(targetId => {
        const cleanTargetId = targetId.replace(/@(g|c)\.us$/i, "");
        return cid === targetId || cleanCid === cleanTargetId;
      });
    });
    if (isFromTargetGroup) {
      return { handled: false, reason: "Ignored message originating from the target doctors group" };
    }
  }

  if (!messageText) {
    const typeMsg = rawBody.messageData?.typeMessage || typeWebhook;
    let skipReason = "No text content found in webhook payload";
    if (typeMsg === "reactionMessage") skipReason = "Ignored reaction emoji";
    else if (typeMsg === "deletedMessage") skipReason = "Ignored deleted message";
    else if (typeMsg === "stickerMessage") skipReason = "Ignored sticker";
    else if (typeMsg === "audioMessage") skipReason = "Ignored audio message";
    else if (typeMsg === "pollMessage" || typeMsg === "pollUpdateMessage") skipReason = "Ignored poll message";
    else if (typeMsg === "locationMessage") skipReason = "Ignored location message";
    else if (typeMsg === "contactMessage" || typeMsg === "contactsArrayMessage") skipReason = "Ignored contact card";

    recordWebhookAuditLog({
      source,
      senderChatId,
      senderName,
      typeWebhook,
      textSnippet: "",
      handled: false,
      reason: skipReason
    });

    return { handled: false, reason: skipReason };
  }

  // Check source group if specified (supports comma/semicolon/space separated list of monitored groups)
  const monitoredGroupRaw = process.env.WHATSAPP_CALLS_SOURCE_GROUP_ID?.trim() || "";
  let matchesMonitored = true;
  let monitoredGroups: string[] = [];

  if (monitoredGroupRaw && monitoredGroupRaw.toLowerCase() !== "all" && monitoredGroupRaw !== "*") {
    monitoredGroups = monitoredGroupRaw
      .split(/[,;\s]+/)
      .map(g => g.trim().toLowerCase().replace(/['"]/g, ""))
      .filter(Boolean);

    if (monitoredGroups.length > 0) {
      matchesMonitored = candidateChatIds.some(cid => {
        const cleanCid = cid.replace(/@(g|c)\.us$/i, "");
        return monitoredGroups.some(mg => {
          const cleanMg = mg.replace(/@(g|c)\.us$/i, "");
          return cid === mg || cleanCid === cleanMg || cleanCid.includes(cleanMg) || cleanMg.includes(cleanCid);
        });
      });
    }
  }

  // 2. Parse DoctorCall format
  const parsed = parseDoctorCallMessage(messageText);

  // If this message does not match DoctorCall format:
  if (!parsed) {
    const skipReason = !matchesMonitored && monitoredGroups.length > 0
      ? `Ignored message from chat ${senderChatId} (monitored: ${monitoredGroups.join(", ")})`
      : "Message does not match DoctorCall category pattern";

    recordWebhookAuditLog({
      source,
      senderChatId,
      senderName,
      typeWebhook,
      textSnippet,
      handled: false,
      reason: skipReason
    });

    return { handled: false, reason: skipReason };
  }

  // 3. Resolve active shift, call date (8:00 AM hospital shift cutoff), deterministic call ID, and content fingerprint
  const now = new Date();
  const callTime = resolveHospitalCallDate(parsed.callDate, now);
  const activeShifts = getCairoActiveShifts(callTime);
  const targetCallDate = resolveHospitalDutyDate(parsed.callDate, now);
  const isSimulation = source === "simulation" || (Boolean(idMessage) && idMessage.startsWith("sim_"));
  const callId =
    idMessage && !idMessage.startsWith("sim_")
      ? `call_msg_${idMessage}`
      : `call_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const callFingerprint = buildDoctorCallFingerprint({
    callDate: targetCallDate,
    department: parsed.canonicalDepartment,
    room: parsed.room,
    patientBarcode: parsed.patientBarcode,
    patientName: parsed.patientName,
    notes: parsed.notes,
    rawMessage: parsed.rawMessage
  });

  // Persistent & distributed deduplication BEFORE fetching check-ins or sending WhatsApp alerts:
  // 1) Local-file dedupe when Supabase is not configured
  // 2) 10-minute content-fingerprint dedupe (blocks duplicate calls even when idMessage differs or is missing)
  // 3) Atomic PostgreSQL INSERT claim on primary key `id` (prevents concurrent Vercel instances from double-sending)
  if (!isSimulation) {
    if (!getSupabase() && idMessage && source === "poll") {
      try {
        const persistedSet = await checkPersistedCallIds([callId], { skipInMemoryCache: true });
        if (persistedSet.has(callId)) {
          markMessageIdProcessed(idMessage);
          return { handled: false, reason: "Duplicate message ID (already persisted in local storage)" };
        }
      } catch (_) {}
    }

    const contentCheck = await checkRecentDuplicateCallContent({
      fingerprint: callFingerprint,
      callDate: targetCallDate,
      excludeCallId: callId
    });
    if (contentCheck.isDuplicate) {
      if (idMessage) markMessageIdProcessed(idMessage);
      recordWebhookAuditLog({
        source,
        senderChatId,
        senderName,
        typeWebhook,
        textSnippet,
        handled: false,
        reason: `Duplicate call content (matched ${contentCheck.matchedCallId} within 10m window)`
      });
      return {
        handled: false,
        reason: `Duplicate call content (already dispatched within 10 minutes: ${contentCheck.matchedCallId})`
      };
    }
    if (contentCheck.dbError && source === "poll") {
      // Fail closed on polling DB errors so transient Supabase blips never trigger duplicate dispatches;
      // clear in-memory ID so the next 2-minute poll retries once Supabase recovers.
      if (idMessage) processedMessageIds.delete(idMessage);
      return {
        handled: false,
        reason: `Poll aborted (fail-closed): database error during content deduplication (${contentCheck.dbError})`
      };
    }

    const claimRes = await claimDoctorCallInDatabase({
      callId,
      callDate: targetCallDate,
      createdAt: now.toISOString(),
      parsed
    });
    if (!claimRes.claimed) {
      if (claimRes.reason === "already_claimed") {
        if (idMessage) markMessageIdProcessed(idMessage);
        markCallFingerprintProcessed(callFingerprint);
        recordWebhookAuditLog({
          source,
          senderChatId,
          senderName,
          typeWebhook,
          textSnippet,
          handled: false,
          reason: "Duplicate message ID (already claimed/persisted in database)"
        });
        return { handled: false, reason: "Duplicate message ID (already claimed/persisted in database)" };
      }
      if (source === "poll") {
        // Fail closed on transient DB error during poll; allow retry on next sweep
        if (idMessage) processedMessageIds.delete(idMessage);
        return {
          handled: false,
          reason: `Poll aborted (fail-closed): database error while claiming call (${claimRes.error})`
        };
      }
    }

    markCallFingerprintProcessed(callFingerprint);
  }

  // If this IS a valid DoctorCall, NEVER DROP IT!
  // If the chat didn't strictly match WHATSAPP_CALLS_SOURCE_GROUP_ID, log a clear notice and proceed
  if (!matchesMonitored && monitoredGroups.length > 0) {
    console.warn(
      `[DoctorCall] ⚠️ Notice: Incoming message from chat "${senderChatId}" matched DoctorCall format, but chat ID is not explicitly listed in WHATSAPP_CALLS_SOURCE_GROUP_ID ("${monitoredGroupRaw}"). Proceeding with dispatch to prevent dropped hospital emergency call.`
    );
  }

  console.log(`[DoctorCall] Received call for Room ${parsed.room}, Dept: "${parsed.departmentRaw}" -> "${parsed.canonicalDepartment}". Resolved Duty Date: "${targetCallDate}". Active Cairo Shifts: [${activeShifts.join(", ")}]`);

  // 4. Match checked-in doctors for this exact date from monthly roster
  const allCheckins = await getActiveCheckins(targetCallDate);
  const matchingDoctors: DispatchedDoctorInfo[] = [];

  for (const c of allCheckins) {
    const docDept = normalizeSpecialty(c.department).department;
    if (docDept.toLowerCase() === parsed.canonicalDepartment.toLowerCase()) {
      if (matchesActiveShift(c.shifts, activeShifts)) {
        matchingDoctors.push({
          id: c.id,
          name: c.doctorName,
          arabicName: c.doctorArabicName,
          phone: c.mobileNumber || "",
          waPhone: toWhatsAppPhone(c.mobileNumber),
          shifts: c.shifts || []
        });
      }
    }
  }

  // Resilient Fallback: If no doctor matched current active shift window, but a doctor in that department
  // checked in today, include them as on-duty coverage during day shifts so urgent calls are never missed.
  // CRITICAL RULE: When a call is after 9 PM, send to doctors at night shifts only (no off-shift fallback).
  let usedShiftFallback = false;
  const isNightOnlyWindow = activeShifts.every(s => s === "Night shift" || s === "24 shift");
  if (matchingDoctors.length === 0 && !isNightOnlyWindow) {
    for (const c of allCheckins) {
      const docDept = normalizeSpecialty(c.department).department;
      if (docDept.toLowerCase() === parsed.canonicalDepartment.toLowerCase()) {
        matchingDoctors.push({
          id: c.id,
          name: c.doctorName,
          arabicName: c.doctorArabicName,
          phone: c.mobileNumber || "",
          waPhone: toWhatsAppPhone(c.mobileNumber),
          shifts: c.shifts || []
        });
        usedShiftFallback = true;
      }
    }
  }

  let status: "dispatched" | "no_doctor_present" | "failed" | "paused" = "no_doctor_present";
  let dispatchReason = "";

  // 5. Check if automation is paused by admin
  if (isAutomationPaused()) {
    console.log(`[DoctorCall] ⏸️ Automation is currently PAUSED by admin. Recording call silently without dispatch.`);
    status = "paused";
    dispatchReason = "Automation paused by admin in settings";
  } else if (matchingDoctors.length === 0) {
    console.warn(`[DoctorCall] ⚠️ No doctor checked in for department "${parsed.canonicalDepartment}". Logged silently.`);
    status = "no_doctor_present";
    dispatchReason = `No doctor registered/checked-in today for ${parsed.canonicalDepartment}`;
  } else {
    // 6. Format alert and dispatch to target group
    const targetGroupId = getDoctorCallTargetGroupId();
    if (!targetGroupId) {
      console.error("[DoctorCall] Target WhatsApp group ID (WHATSAPP_DOCTOR_CALL_GROUP_ID) not configured in environment variables.");
      status = "failed";
      dispatchReason = "WHATSAPP_DOCTOR_CALL_GROUP_ID not configured";
    } else {
      const alertText = formatDoctorCallAlert({
        doctors: matchingDoctors,
        specialty: parsed.canonicalDepartment,
        room: parsed.room,
        patientName: parsed.patientName,
        patientBarcode: parsed.patientBarcode,
        notes: parsed.notes,
        isOffShiftCoverage: usedShiftFallback
      });

      console.log(`[DoctorCall] Dispatching alert to target group ${targetGroupId}:\n${alertText}`);
      const dispatchRes = await sendDoctorAlert({
        chatId: targetGroupId,
        message: alertText,
        callId
      });

      if (dispatchRes.success) {
        console.log(`[DoctorCall] ✅ Alert dispatched successfully (ID: ${dispatchRes.idMessage})`);
        status = "dispatched";
        dispatchReason = `Alert delivered to ${matchingDoctors.map(d => d.name).join(", ")}`;
      } else {
        console.error(`[DoctorCall] ❌ Failed to dispatch alert: ${dispatchRes.error}`);
        status = "failed";
        dispatchReason = `Green-API dispatch failed: ${dispatchRes.error}`;
      }
    }
  }

  // Record audit log
  recordWebhookAuditLog({
    source,
    senderChatId,
    senderName,
    typeWebhook,
    textSnippet,
    handled: true,
    status,
    reason: dispatchReason,
    matchedDoctors: matchingDoctors.map(d => d.name)
  });

  // 7. Save record
  const record: DoctorCallRecord = {
    id: callId,
    callDate: targetCallDate,
    createdAt: now.toISOString(),
    room: parsed.room,
    department: parsed.canonicalDepartment,
    rawDepartment: parsed.departmentRaw,
    patientName: parsed.patientName || "N/A",
    patientBarcode: parsed.patientBarcode || "N/A",
    admittingPhysician: parsed.admittingPhysician || "N/A",
    callerName: parsed.callerName || "N/A",
    dispatchedDoctors: matchingDoctors,
    status,
    notes: parsed.notes,
    rawMessage: parsed.rawMessage
  };

  // If dispatch did not actually send (failed / no_doctor_present / paused), release the in-memory content fingerprint
  // so a genuine re-call after a doctor checks in or after a transient send failure isn't suppressed.
  if (status !== "dispatched") {
    recentCallFingerprints.delete(callFingerprint);
  }

  await saveDoctorCallRecord(record);
  return { handled: true, callRecord: record };
}

// Track groups where getChatHistory is blocked by Green-API Developer Plan 3-chat quota (HTTP 466)
// so we don't repeatedly call getChatHistory and trigger endless quotaExceeded webhook storms.
const QUOTA_BLOCKED_HISTORY_GROUPS = new Set<string>();

/**
 * Polls Green-API receiveNotification queue AND Journal API (lastIncomingMessages / lastOutgoingMessages).
 * Crucial failsafe when webhooks are blocked by Green-API's 3-chat developer plan 'quotaExceeded' limit.
 */
export async function pollGreenApiNotifications(params: {
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
  maxCount?: number;
  skipQueueDrain?: boolean;
  journalMinutes?: number;
  incomingOnly?: boolean;
}): Promise<{
  polledCount: number;
  handledCount: number;
  results: any[];
}> {
  if (inFlightPollPromise) {
    return inFlightPollPromise;
  }

  const runPromise = runPollGreenApiNotificationsInternal(params);
  inFlightPollPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (inFlightPollPromise === runPromise) {
      inFlightPollPromise = null;
    }
  }
}

async function runPollGreenApiNotificationsInternal(params: {
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
  maxCount?: number;
  skipQueueDrain?: boolean;
  journalMinutes?: number;
  incomingOnly?: boolean;
}): Promise<{
  polledCount: number;
  handledCount: number;
  results: any[];
}> {
  const idInstance = process.env.GREEN_API_ID_INSTANCE?.trim();
  const apiTokenInstance = process.env.GREEN_API_API_TOKEN_INSTANCE?.trim();

  if (!idInstance || !apiTokenInstance) {
    return { polledCount: 0, handledCount: 0, results: [] };
  }

  const {
    getActiveCheckins,
    maxCount = 5,
    skipQueueDrain = false,
    journalMinutes = 1440,
    incomingOnly = false
  } = params;
  let polled = 0;
  let handled = 0;
  const results: any[] = [];

  // 1. Drain standard receiveNotification queue (when webhookUrl is empty or queued items exist)
  if (!skipQueueDrain) {
    for (let i = 0; i < maxCount; i++) {
      try {
        const receiveUrl = `https://api.green-api.com/waInstance${idInstance}/receiveNotification/${apiTokenInstance}`;
        const res = await fetch(receiveUrl, { cache: "no-store" as RequestCache });
        const data: any = await res.json().catch(() => null);

        if (!data || !data.receiptId) {
          break; // Queue is empty
        }

        polled++;
        const receiptId = data.receiptId;
        const rawBody = data.body;

        console.log(`[Green-API Poller] Found queued notification (Receipt ID: ${receiptId}, type: ${rawBody?.typeWebhook})`);

        // If the queued notification is quotaExceeded, delete it and let step 2 fetch from Journal API
        if (rawBody?.typeWebhook?.toLowerCase() !== "quotaexceeded") {
          const processResult = await processDoctorCallWebhook({
            rawBody,
            getActiveCheckins,
            source: "poll"
          });

          results.push({ receiptId, ...processResult });
          if (processResult.handled) {
            handled++;
          }
        }

        // Delete receipt from Green-API queue so it won't be delivered again
        const deleteUrl = `https://api.green-api.com/waInstance${idInstance}/deleteNotification/${apiTokenInstance}/${receiptId}`;
        await fetch(deleteUrl, { method: "DELETE" }).catch(() => {});
      } catch (err: any) {
        console.warn("[Green-API Poller] Error polling notification:", err.message);
        break;
      }
    }
  }

  // 2. Direct Journal Fetch (bypasses Green-API 3-chat 'quotaExceeded' webhook block)
  // IMPORTANT: Green-API Journal endpoints (lastIncomingMessages / lastOutgoingMessages) enforce a strict
  // 1 request/second rate limit per instance. Never call them concurrently via Promise.all!
  try {
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
    const journalMessagesMap = new Map<string, any>();

    const addJournalItems = (items: any) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        if (item.isDeleted || item.typeMessage === "deletedMessage") continue;
        const msgId = item.idMessage || "";
        if (!msgId) continue;
        if (!journalMessagesMap.has(msgId)) {
          journalMessagesMap.set(msgId, item);
        }
      }
    };

    const fetchJournalEndpoint = async (url: string) => {
      let res = await fetch(url, { cache: "no-store" as RequestCache }).catch(() => null);
      if (res && res.status === 429 && !isTestEnv) {
        // Respect 1 req/sec rate limit and retry once
        await new Promise(r => setTimeout(r, 1100));
        res = await fetch(url, { cache: "no-store" as RequestCache }).catch(() => null);
      }
      if (res && res.ok) {
        const data = await res.json().catch(() => []);
        addJournalItems(data);
      }
    };

    // 2a. Fetch lastIncomingMessages first
    const incomingUrl = `https://api.green-api.com/waInstance${idInstance}/lastIncomingMessages/${apiTokenInstance}?minutes=${journalMinutes}`;
    await fetchJournalEndpoint(incomingUrl);

    // 2b. Fetch lastOutgoingMessages sequentially after 1.05s (unless incomingOnly is set)
    if (!incomingOnly) {
      if (!isTestEnv) {
        await new Promise(r => setTimeout(r, 1050));
      }
      const outgoingUrl = `https://api.green-api.com/waInstance${idInstance}/lastOutgoingMessages/${apiTokenInstance}?minutes=${journalMinutes}`;
      await fetchJournalEndpoint(outgoingUrl);
    }

    // 2c. Only attempt getChatHistory on manual/foreground polls (!skipQueueDrain) and only for groups
    // that haven't already returned 466 Quota Exceeded (since calling getChatHistory on a quota-blocked group
    // causes Green-API to emit a new quotaExceeded webhook).
    const monitoredGroupRaw = process.env.WHATSAPP_CALLS_SOURCE_GROUP_ID?.trim() || "";
    if (!skipQueueDrain && monitoredGroupRaw && monitoredGroupRaw.toLowerCase() !== "all" && monitoredGroupRaw !== "*") {
      const sourceGroups = monitoredGroupRaw
        .split(/[,;\s]+/)
        .map(g => g.trim().replace(/['"]/g, ""))
        .filter(Boolean)
        .map(g => (g.includes("@") ? g : `${g}@g.us`));

      for (const groupChatId of sourceGroups) {
        if (QUOTA_BLOCKED_HISTORY_GROUPS.has(groupChatId.toLowerCase())) {
          continue;
        }
        const historyUrl = `https://api.green-api.com/waInstance${idInstance}/getChatHistory/${apiTokenInstance}`;
        const histRes = await fetch(historyUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chatId: groupChatId, count: 25 })
        }).catch(() => null);

        if (histRes) {
          if (histRes.status === 466) {
            QUOTA_BLOCKED_HISTORY_GROUPS.add(groupChatId.toLowerCase());
          } else if (histRes.ok) {
            const histData = await histRes.json().catch(() => []);
            addJournalItems(histData);
          }
        }
      }
    }

    if (journalMessagesMap.size > 0) {
      const outboundTargetGroupIds = getAllOutboundTargetGroupIds();

      // First pass: filter in memory by processedMessageIds, targetGroup exclusion, and DoctorCall format BEFORE touching Supabase!
      // This ensures non-DoctorCall chat messages and already-seen IDs trigger ZERO database queries.
      const candidateMessages: any[] = [];
      for (const [msgId, msg] of journalMessagesMap.entries()) {
        if (hasProcessedMessageId(msgId)) {
          continue;
        }

        const chatId = String(msg.chatId || msg.senderId || "").trim().toLowerCase();
        const cleanChatId = chatId.replace(/@(g|c)\.us$/i, "");
        const isFromOutboundTarget = outboundTargetGroupIds.some(targetId => {
          const cleanTargetId = targetId.replace(/@(g|c)\.us$/i, "");
          return chatId === targetId || cleanChatId === cleanTargetId;
        });
        if (isFromOutboundTarget) {
          markMessageIdProcessed(msgId);
          continue;
        }

        const msgText =
          msg.textMessage ||
          msg.extendedTextMessage?.text ||
          msg.extendedTextMessageData?.text ||
          msg.caption ||
          msg.message ||
          "";

        if (!msgText) {
          continue;
        }

        // Only ingest messages that match DoctorCall format
        const parsed = parseDoctorCallMessage(msgText);
        if (!parsed) {
          markMessageIdProcessed(msgId);
          continue;
        }

        candidateMessages.push(msg);
      }

      // Second pass: if there are candidate DoctorCall messages not yet in memory, check only their IDs against Supabase.
      // Fail closed if Supabase throws a transient error so we never re-dispatch the entire 15-min journal window.
      const newCallMessages: any[] = [];
      if (candidateMessages.length > 0) {
        const candidateIds = candidateMessages.map(m => `call_msg_${m.idMessage}`);
        let existingIds: Set<string>;
        try {
          existingIds = await checkPersistedCallIds(candidateIds, { throwOnError: true });
        } catch (dedupeErr: any) {
          console.warn(
            "[Green-API Journal Poller] Aborting journal sweep (fail-closed) due to Supabase deduplication error:",
            dedupeErr?.message || dedupeErr
          );
          return { polledCount: polled, handledCount: handled, results };
        }
        for (const msg of candidateMessages) {
          if (existingIds.has(`call_msg_${msg.idMessage}`)) {
            markMessageIdProcessed(msg.idMessage);
            continue;
          }
          newCallMessages.push(msg);
        }
      }

      // Sort chronologically (oldest first)
      newCallMessages.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));

      for (const msg of newCallMessages) {
        polled++;
        console.log(
          `[Green-API Journal Poller] Ingesting DoctorCall message ${msg.idMessage} from chat ${msg.chatId}`
        );
        const processResult = await processDoctorCallWebhook({
          rawBody: msg,
          getActiveCheckins,
          source: "poll"
        });
        results.push({ idMessage: msg.idMessage, ...processResult });
        if (processResult.handled) {
          handled++;
        }
      }
    }
  } catch (err: any) {
    console.warn("[Green-API Poller] Error fetching journal messages:", err.message);
  }

  return { polledCount: polled, handledCount: handled, results };
}

/**
 * Re-dispatches a call record manually from the admin panel
 */
export async function reDispatchDoctorCall(params: {
  callId: string;
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
}): Promise<{
  success: boolean;
  message: string;
  record?: DoctorCallRecord;
}> {
  const { callId, getActiveCheckins } = params;
  const target = await getDoctorCallRecordById(callId);

  if (!target) {
    return { success: false, message: "Doctor call record not found." };
  }

  const now = new Date();
  const referenceDate = target.createdAt ? new Date(target.createdAt) : now;
  const validRef = isNaN(referenceDate.getTime()) ? now : referenceDate;

  // Extract original raw message date if available to accurately recover any corrupted callDates
  let rawDateToResolve = target.callDate;
  if (target.rawMessage) {
    const parsed = parseDoctorCallMessage(target.rawMessage);
    if (parsed?.callDate) {
      rawDateToResolve = parsed.callDate;
    }
  }

  const targetDate = resolveHospitalDutyDate(rawDateToResolve, validRef);
  const callTime = resolveHospitalCallDate(rawDateToResolve, validRef);
  const activeShifts = getCairoActiveShifts(callTime);
  target.callDate = targetDate;
  const allCheckins = await getActiveCheckins(targetDate);
  const matchingDoctors: DispatchedDoctorInfo[] = [];

  for (const c of allCheckins) {
    const docDept = normalizeSpecialty(c.department).department;
    if (docDept.toLowerCase() === target.department.toLowerCase()) {
      if (matchesActiveShift(c.shifts, activeShifts)) {
        matchingDoctors.push({
          id: c.id,
          name: c.doctorName,
          arabicName: c.doctorArabicName,
          phone: c.mobileNumber || "",
          waPhone: toWhatsAppPhone(c.mobileNumber),
          shifts: c.shifts || []
        });
      }
    }
  }

  let usedShiftFallback = false;
  const isNightOnlyWindow = activeShifts.every(s => s === "Night shift" || s === "24 shift");
  if (matchingDoctors.length === 0 && !isNightOnlyWindow) {
    for (const c of allCheckins) {
      const docDept = normalizeSpecialty(c.department).department;
      if (docDept.toLowerCase() === target.department.toLowerCase()) {
        matchingDoctors.push({
          id: c.id,
          name: c.doctorName,
          arabicName: c.doctorArabicName,
          phone: c.mobileNumber || "",
          waPhone: toWhatsAppPhone(c.mobileNumber),
          shifts: c.shifts || []
        });
        usedShiftFallback = true;
      }
    }
  }

  if (matchingDoctors.length === 0) {
    target.status = "no_doctor_present";
    target.dispatchedDoctors = [];
    await saveDoctorCallRecord(target);
    return {
      success: false,
      message: `No doctor currently checked in for ${target.department}.`,
      record: target
    };
  }

  const targetGroupId = getDoctorCallTargetGroupId();
  if (!targetGroupId) {
    return { success: false, message: "Target WhatsApp group ID (WHATSAPP_DOCTOR_CALL_GROUP_ID) is not configured in environment variables." };
  }

  const alertText = formatDoctorCallAlert({
    doctors: matchingDoctors,
    specialty: target.department,
    room: target.room,
    patientName: target.patientName,
    patientBarcode: target.patientBarcode,
    notes: target.notes,
    isOffShiftCoverage: usedShiftFallback
  });

  const dispatchRes = await sendDoctorAlert({
    chatId: targetGroupId,
    message: alertText,
    callId: `${target.id}#${Date.now()}`
  });

  if (!dispatchRes.success) {
    target.status = "failed";
    await saveDoctorCallRecord(target);
    return { success: false, message: `Green-API error: ${dispatchRes.error}` };
  }

  target.status = "dispatched";
  target.dispatchedDoctors = matchingDoctors;
  await saveDoctorCallRecord(target);

  return {
    success: true,
    message: `Dispatched to ${matchingDoctors.length} doctor(s) successfully!`,
    record: target
  };
}

export interface CustomDoctorCallPayload {
  room: string;
  department: string;
  date?: string;
  patientName?: string;
  patientBarcode?: string;
  admittingPhysician?: string;
  callerName?: string;
  notes?: string;
  customMessage?: string;
  selectedDoctorIds?: string[];
}

export interface CustomDoctorCallPreviewResult {
  success: boolean;
  canonicalDepartment: string;
  callDate: string;
  activeShifts: string[];
  matchingDoctors: DispatchedDoctorInfo[];
  allDepartmentDoctors: DispatchedDoctorInfo[];
  isOffShiftCoverage: boolean;
  formattedMessage: string;
  targetGroupId?: string;
  error?: string;
}

/**
 * Previews the matched attending physicians from the monthly sheet
 * and generates the WhatsApp message alert for review before sending.
 */
export async function previewCustomDoctorCall(params: {
  payload: CustomDoctorCallPayload;
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
}): Promise<CustomDoctorCallPreviewResult> {
  const { payload, getActiveCheckins } = params;
  const rawDept = (payload.department || "").trim();
  const { department: canonicalDepartment } = normalizeSpecialty(rawDept);

  const now = new Date();
  const targetDate = resolveHospitalDutyDate(payload.date, now);
  const callTime = resolveHospitalCallDate(payload.date, now);
  const activeShifts = getCairoActiveShifts(callTime);

  const allCheckins = await getActiveCheckins(targetDate);
  const onShiftDoctors: DispatchedDoctorInfo[] = [];
  const allDeptDoctors: DispatchedDoctorInfo[] = [];

  for (const c of allCheckins) {
    const docDept = normalizeSpecialty(c.department).department;
    if (docDept.toLowerCase() === canonicalDepartment.toLowerCase()) {
      const docInfo: DispatchedDoctorInfo = {
        id: c.id,
        name: c.doctorName,
        arabicName: c.doctorArabicName,
        phone: c.mobileNumber || "",
        waPhone: toWhatsAppPhone(c.mobileNumber),
        shifts: c.shifts || []
      };
      allDeptDoctors.push(docInfo);

      if (matchesActiveShift(c.shifts, activeShifts)) {
        onShiftDoctors.push(docInfo);
      }
    }
  }

  const isNightOnlyWindow = activeShifts.every(s => s === "Night shift" || s === "24 shift");
  let finalMatching = onShiftDoctors.length > 0 ? onShiftDoctors : (isNightOnlyWindow ? [] : allDeptDoctors);
  const isOffShiftCoverage = !isNightOnlyWindow && onShiftDoctors.length === 0 && allDeptDoctors.length > 0;

  // If user explicitly pre-selected doctor IDs, filter to those
  if (payload.selectedDoctorIds && payload.selectedDoctorIds.length > 0) {
    const selectedSet = new Set(payload.selectedDoctorIds.map(id => String(id).toLowerCase().trim()));
    finalMatching = finalMatching.filter(d => selectedSet.has(String(d.id).toLowerCase().trim()));
  }

  const targetGroupId = getDoctorCallTargetGroupId();

  // If user provided custom message text, use it; otherwise auto-format
  let formattedMessage = (payload.customMessage || "").trim();
  if (!formattedMessage) {
    formattedMessage = formatDoctorCallAlert({
      doctors: finalMatching,
      specialty: canonicalDepartment,
      room: payload.room || "N/A",
      patientName: payload.patientName,
      patientBarcode: payload.patientBarcode,
      notes: payload.notes,
      isOffShiftCoverage
    });
  }

  return {
    success: true,
    canonicalDepartment,
    callDate: targetDate,
    activeShifts,
    matchingDoctors: finalMatching,
    allDepartmentDoctors: allDeptDoctors,
    isOffShiftCoverage,
    formattedMessage,
    targetGroupId
  };
}

/**
 * Confirms and dispatches the customized Doctor Call message to WhatsApp group,
 * records the call in the database, and creates an audit log entry.
 */
export async function sendCustomDoctorCall(params: {
  payload: CustomDoctorCallPayload;
  getActiveCheckins: (callDate?: string) => Promise<any[]>;
}): Promise<{
  success: boolean;
  message: string;
  idMessage?: string;
  callRecord?: DoctorCallRecord;
  error?: string;
}> {
  const { payload, getActiveCheckins } = params;
  const preview = await previewCustomDoctorCall({ payload, getActiveCheckins });

  const targetGroupId = preview.targetGroupId;
  if (!targetGroupId) {
    return {
      success: false,
      message: "Target WhatsApp group ID is not configured in environment variables (WHATSAPP_DOCTOR_CALL_GROUP_ID).",
      error: "Target WhatsApp group ID missing"
    };
  }

  const finalMessage = (payload.customMessage || "").trim() || preview.formattedMessage;
  const now = new Date();
  const callId = `call_custom_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  console.log(`[Custom DoctorCall] Dispatching to ${targetGroupId} for Room ${payload.room}, Dept ${preview.canonicalDepartment}:`);
  console.log(finalMessage);

  const dispatchRes = await sendDoctorAlert({
    chatId: targetGroupId,
    message: finalMessage,
    callId
  });

  const status: "dispatched" | "no_doctor_present" | "failed" = dispatchRes.success
    ? "dispatched"
    : (preview.matchingDoctors.length === 0 ? "no_doctor_present" : "failed");

  const callRecord: DoctorCallRecord = {
    id: callId,
    callDate: preview.callDate,
    createdAt: now.toISOString(),
    room: payload.room || "N/A",
    department: preview.canonicalDepartment,
    rawDepartment: payload.department || preview.canonicalDepartment,
    patientName: payload.patientName || "N/A",
    patientBarcode: payload.patientBarcode || "N/A",
    admittingPhysician: payload.admittingPhysician || "N/A",
    callerName: payload.callerName || "Manual / Custom Dispatch",
    dispatchedDoctors: preview.matchingDoctors,
    status,
    notes: payload.notes,
    rawMessage: finalMessage
  };

  await saveDoctorCallRecord(callRecord);

  recordWebhookAuditLog({
    source: "simulation",
    senderChatId: targetGroupId,
    senderName: payload.callerName || "Manual Custom Dispatch",
    typeWebhook: "customMessageDispatch",
    textSnippet: finalMessage.slice(0, 120),
    handled: true,
    status,
    reason: dispatchRes.success
      ? `Custom alert delivered to group (paged: ${preview.matchingDoctors.map(d => d.name).join(", ") || "No doctors matched"})`
      : `Green-API dispatch failed: ${dispatchRes.error}`,
    matchedDoctors: preview.matchingDoctors.map(d => d.name)
  });

  if (!dispatchRes.success) {
    return {
      success: false,
      message: `Failed to deliver WhatsApp message: ${dispatchRes.error}`,
      error: dispatchRes.error,
      callRecord
    };
  }

  return {
    success: true,
    message: `Custom Doctor Call delivered successfully to WhatsApp group! (ID: ${dispatchRes.idMessage})`,
    idMessage: dispatchRes.idMessage,
    callRecord
  };
}

