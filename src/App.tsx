import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Hospital,
  User,
  Clock,
  Search,
  CheckCircle,
  AlertCircle,
  Download,
  Trash2,
  Lock,
  Unlock,
  LogOut,
  Plus,
  Stethoscope,
  Users,
  Layers,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Info,
  Moon,
  Sunset,
  Sun,
  Sunrise,
  CloudSun,
  CalendarDays,
  FileSpreadsheet,
  X,
  HelpCircle,
  Phone,
  Loader2,
  Database,
  UserPlus,
  Edit,
  Copy,
  AlertTriangle,
  ShieldAlert,
  Sparkles,
  RefreshCw,
  UserCheck,
  Check,
  ExternalLink,
  Terminal,
  Server,
  Send,
  PhoneCall,
  Play,
  Pause,
  Activity,
  Eye,
  Edit3,
  MessageSquare,
  Command,
  Ban,
  ArrowLeft
} from "lucide-react";
import { CANONICAL_SPECIALTIES, NEPHROLOGY_DOCTOR_IDS, SPECIALTY_OPTIONS } from "./data/specialties.js";
import { useToast } from "./components/common/Toast.tsx";
import { EmptyState } from "./components/common/EmptyState.tsx";
import { TableSkeleton, CardGridSkeleton } from "./components/common/TableSkeleton.tsx";
import { CommandPalette } from "./components/common/CommandPalette.tsx";
import { EntryModeSelector } from "./components/checkin/EntryModeSelector.tsx";
import { WeeklyRosterPlanner } from "./components/checkin/WeeklyRosterPlanner.tsx";
import { EliteLogo } from "./components/common/EliteLogo.tsx";
import { getActiveHospitalSheetDateStr } from "./utils/timezone.ts";

// Shift definition
interface ShiftOption {
  id: string;
  labelEn: string;
  labelAr: string;
  descriptionEn: string;
  descriptionAr: string;
  color: string;
  icon: any;
}

const SHIFT_OPTIONS: ShiftOption[] = [
  {
    id: "Morning shift",
    labelEn: "Morning shift",
    labelAr: "مورنينج",
    descriptionEn: "Morning Shift (8:00 AM - 4:00 PM)",
    descriptionAr: "مناوبة صباحية (٨:٠٠ ص - ٤:٠٠ م)",
    color: "bg-sky-50 text-sky-900 border-sky-200",
    icon: Sun
  },
  {
    id: "Evening shift",
    labelEn: "Evening shift",
    labelAr: "ايڤينينج",
    descriptionEn: "PM Shift (4:00 PM - 12:00 AM)",
    descriptionAr: "مناوبة مسائية (٤:٠٠ م - ١٢:٠٠ ص)",
    color: "bg-amber-50 text-amber-900 border-amber-200",
    icon: Sunset
  },
  {
    id: "Night shift",
    labelEn: "Night shift",
    labelAr: "نايت",
    descriptionEn: "Overnight Duty (12:00 AM - 8:00 AM)",
    descriptionAr: "مناوبة ليلية (١٢:٠٠ ص - ٨:٠٠ ص)",
    color: "bg-emerald-950 text-emerald-100 border-emerald-900",
    icon: Moon
  }
];

const SHIFT_MAP_AR: Record<string, string> = {
  "Morning shift": "مورنينج",
  "Long shift": "لونج",
  "Evening shift": "ايڤينينج",
  "Night shift": "نايت",
  "24 shift": "24"
};

const formatShiftsForDisplay = (shifts: string[]): string => {
  if (!shifts || shifts.length === 0) return "";
  let finalShifts = [...shifts];
  if (finalShifts.length === 3 && 
      finalShifts.includes("Morning shift") && 
      finalShifts.includes("Evening shift") && 
      finalShifts.includes("Night shift")) {
    finalShifts = ["24 shift"];
  }
  return finalShifts.map((sh) => SHIFT_MAP_AR[sh] || sh).join(", ");
};

const formatTimestamp = (timestampStr?: string): string => {
  if (!timestampStr) return "N/A";
  try {
    const d = new Date(timestampStr);
    if (isNaN(d.getTime())) return "N/A";
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const year = String(d.getFullYear()).slice(-2);
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${month}/${day}/${year} ${hours}:${minutes}`;
  } catch (e) {
    return "N/A";
  }
};

function normalizeArabic(text: string): string {
  if (!text) return "";
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ");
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

// Doctor interface matching server
interface Doctor {
  id: string;
  name: string;
  arabicName: string;
  department: string;
  mobileNumber?: string;
}

// Check-in interface matching server
interface CheckIn {
  id: string;
  doctorName: string;
  doctorArabicName: string;
  department: string;
  shifts: string[];
  timestamp: string;
  mobileNumber?: string;
}

const COMMON_DEPARTMENTS: readonly string[] = CANONICAL_SPECIALTIES;

// Dynamic ExcelJS workbook creator (lazy imports ExcelJS to prevent bundle bloat)
const createExcelWorkbook = async () => {
  const excelModule = await import("exceljs");
  const ExcelClass = (excelModule as any).default || excelModule;
  return new ExcelClass.Workbook();
};

// Isolated Live Clock component to prevent root-level full tree re-renders every 1s
function LiveClock() {
  const [liveTime, setLiveTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setLiveTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const day = String(liveTime.getDate()).padStart(2, '0');
  const month = String(liveTime.getMonth() + 1).padStart(2, '0');
  const year = liveTime.getFullYear();
  let hours = liveTime.getHours();
  const minutes = String(liveTime.getMinutes()).padStart(2, '0');
  const seconds = String(liveTime.getSeconds()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const hoursStr = String(hours).padStart(2, '0');
  const formatted = `${day}/${month}/${year} | ${hoursStr}:${minutes}:${seconds} ${ampm}`;

  return (
    <p className="text-[13px] text-white/90 font-normal font-mono tabular-nums">
      {formatted}
    </p>
  );
}

export default function App() {
  const toast = useToast();

  // Convenience & Ergonomics Refs & States
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const physicianInputRef = useRef<HTMLInputElement>(null);
  const submitResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [adminShiftFilter, setAdminShiftFilter] = useState<string>("All");
  const [dbPhoneFilter, setDbPhoneFilter] = useState<"all" | "has_phone" | "missing_phone">("all");
  const [isPhoneManagerExpanded, setIsPhoneManagerExpanded] = useState(false);

  // Live Cairo Shift Recommendation helper
  const getRecommendedCairoShift = (): string => {
    try {
      const hourStr = new Intl.DateTimeFormat("en-US", {
        timeZone: "Africa/Cairo",
        hour: "numeric",
        hour12: false
      }).format(new Date());
      const hour = parseInt(hourStr, 10);
      if (hour >= 8 && hour < 16) return "Morning shift";
      if (hour >= 16 && hour < 24) return "Evening shift";
      return "Night shift";
    } catch {
      return "Morning shift";
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied", `${label} copied to clipboard.`);
    } catch {
      toast.error("Copy Failed", "Could not access clipboard.");
    }
  };

  // Navigation & Screen states
  const [isAdminMode, setIsAdminMode] = useState(false);
  const [checkinEntryMode, setCheckinEntryMode] = useState<"select" | "daily" | "weekly">("select");
  const [adminPasscode, setAdminPasscode] = useState("");
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(false);
  const [adminRole, setAdminRole] = useState<"admin" | "coordinator" | null>(null);
  const [adminError, setAdminError] = useState("");
  const [showAdminLogin, setShowAdminLogin] = useState(false);

  // Doctor Form states
  const [inputId, setInputId] = useState("");
  const [searched, setSearched] = useState(false);
  const [foundDoctor, setFoundDoctor] = useState<Doctor | null>(null);
  
  // Custom Registration (if ID is not in predefined database)
  const [isManualReg, setIsManualReg] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualArabicName, setManualArabicName] = useState("");
  const [manualDept, setManualDept] = useState("");

  // Shift selection (maximum of 2)
  const [selectedShifts, setSelectedShifts] = useState<string[]>([]);
  
  // Submission & Alert feedback
  const [submitting, setSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<CheckIn | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [searchFieldError, setSearchFieldError] = useState("");

  // Admin Data states
  const [checkins, setCheckins] = useState<CheckIn[]>([]);
  const [loadingCheckins, setLoadingCheckins] = useState(false);
  const [hasLoadedCheckins, setHasLoadedCheckins] = useState(false);
  const [checkinsError, setCheckinsError] = useState<string | null>(null);
  const [isDeletingCheckin, setIsDeletingCheckin] = useState(false);
  const [isClearingAllCheckins, setIsClearingAllCheckins] = useState(false);
  const [isClearingMonthlyCheckins, setIsClearingMonthlyCheckins] = useState(false);
  const [adminSearch, setAdminSearch] = useState("");
  const [adminDeptFilter, setAdminDeptFilter] = useState("All");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showMonthlyResetConfirm, setShowMonthlyResetConfirm] = useState(false);
  const showWeeklyResetConfirm = showMonthlyResetConfirm;
  const setShowWeeklyResetConfirm = setShowMonthlyResetConfirm;
  const [suggestions, setSuggestions] = useState<Doctor[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isDownloadingDaily, setIsDownloadingDaily] = useState(false);
  const [isDownloadingMonthly, setIsDownloadingMonthly] = useState(false);
  const isDownloadingWeekly = isDownloadingMonthly;
  const setIsDownloadingWeekly = setIsDownloadingMonthly;
  const [isSendingWhatsApp, setIsSendingWhatsApp] = useState(false);

  // Editing active checked-in doctor phone number
  const [editingCheckedInDoctorId, setEditingCheckedInDoctorId] = useState<string | null>(null);
  const [editingCheckedInPhone, setEditingCheckedInPhone] = useState("");
  const [isUpdatingCheckedInPhone, setIsUpdatingCheckedInPhone] = useState(false);

  // Historical / Date-Specific Roster Selection & Editing states
  const [rosterDateFilter, setRosterDateFilter] = useState<string>(""); // "" = Live Today, "YYYY-MM-DD" = Specific Date
  const [rosterDatesList, setRosterDatesList] = useState<Array<{
    date: string;
    englishWeekday: string;
    arabicWeekday: string;
    formattedDate: string;
    doctorsCount: number;
    departmentsCount: number;
    isToday: boolean;
    isUpcoming?: boolean;
  }>>([]);
  const [activeTodaySheetDate, setActiveTodaySheetDate] = useState<string>("");
  const [dateCheckins, setDateCheckins] = useState<CheckIn[]>([]);
  const [loadingDateCheckins, setLoadingDateCheckins] = useState<boolean>(false);
  const [deleteConfirmTimestamp, setDeleteConfirmTimestamp] = useState<string>("");

  // Full Add / Edit Check-In Modal state (works for any previous date or today)
  const [isCheckinModalOpen, setIsCheckinModalOpen] = useState<boolean>(false);
  const [checkinModalMode, setCheckinModalMode] = useState<"add" | "edit">("edit");
  const [isSavingCheckinModal, setIsSavingCheckinModal] = useState<boolean>(false);
  const [checkinModalSearch, setCheckinModalSearch] = useState<string>("");
  const [checkinModalSuggestions, setCheckinModalSuggestions] = useState<Doctor[]>([]);
  const [checkinFormData, setCheckinFormData] = useState<{
    originalId: string;
    originalDate: string;
    originalTimestamp: string;
    id: string;
    doctorName: string;
    doctorArabicName: string;
    department: string;
    shifts: string[];
    mobileNumber: string;
    date: string;
    syncMasterProfile: boolean;
  }>({
    originalId: "",
    originalDate: "",
    originalTimestamp: "",
    id: "",
    doctorName: "",
    doctorArabicName: "",
    department: "Internal Medicine",
    shifts: ["Morning shift"],
    mobileNumber: "",
    date: "",
    syncMasterProfile: true,
  });

  // Admin Navigation Sub-Tab ("roster" | "database" | "duplicates" | "supabase" | "calls" | "prayer")
  const [adminTab, setAdminTab] = useState<"roster" | "database" | "duplicates" | "calls" | "prayer">("roster");

  // Inpatient Ward Doctor Calls states
  const [doctorCalls, setDoctorCalls] = useState<any[]>([]);
  const [loadingDoctorCalls, setLoadingDoctorCalls] = useState(false);
  const [callsSearch, setCallsSearch] = useState("");
  const [callsDeptFilter, setCallsDeptFilter] = useState("All");
  const [callsStatusFilter, setCallsStatusFilter] = useState("All");
  const [callsDateFilter, setCallsDateFilter] = useState(() => {
    try {
      const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "Africa/Cairo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "numeric",
        hourCycle: "h23"
      });
      const parts = formatter.formatToParts(new Date());
      const year = parts.find(p => p.type === "year")?.value || "";
      const month = parts.find(p => p.type === "month")?.value || "";
      const day = parts.find(p => p.type === "day")?.value || "";
      const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
      const d = new Date(`${year}-${month}-${day}T12:00:00Z`);
      if (hour < 8) {
        d.setUTCDate(d.getUTCDate() - 1);
      }
      return d.toISOString().split("T")[0];
    } catch {
      return "";
    }
  });
  const [redispatchingCallId, setRedispatchingCallId] = useState<string | null>(null);
  const [callActionFeedback, setCallActionFeedback] = useState<{ id: string; success: boolean; message: string } | null>(null);

  // WhatsApp Automation Diagnostics & Controls
  const [automationStatus, setAutomationStatus] = useState<{
    configured: boolean;
    hasInstanceId: boolean;
    hasToken: boolean;
    hasSenderInstanceId?: boolean;
    hasSenderToken?: boolean;
    senderStateInstance?: string;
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
  } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  // Muslim Prayer Times WhatsApp Automation states
  const [prayerStatus, setPrayerStatus] = useState<{
    enabled: boolean;
    isPaused: boolean;
    cairo_now: string;
    cairo_time: string;
    configured_groups_count: number;
    available_groups?: Array<{ id: string; name: string; sourceEnv: string }>;
    selected_groups?: string[];
    max_selected_groups?: number;
    today: {
      date: string;
      times: Array<{ id?: string; prayer: string; prayer_time: string }>;
      notifications: Array<{ id?: string; prayer: string; status: string; sent_at?: string; error?: string }>;
    };
    upcoming_days_cached: number;
    upcoming_dates: string[];
  } | null>(null);
  const [loadingPrayerStatus, setLoadingPrayerStatus] = useState(false);
  const [isTogglingPrayerPause, setIsTogglingPrayerPause] = useState(false);
  const [isTriggeringPrayerFetch, setIsTriggeringPrayerFetch] = useState(false);
  const [isSendingPrayerTest, setIsSendingPrayerTest] = useState(false);
  const [isUpdatingPrayerGroups, setIsUpdatingPrayerGroups] = useState(false);
  const [testingGroupId, setTestingGroupId] = useState<string | null>(null);
  const [copiedPrayerSql, setCopiedPrayerSql] = useState(false);
  const [prayerActionFeedback, setPrayerActionFeedback] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const PRAYER_MIGRATION_SQL = `-- Alexandria Egypt Prayer Times Schema
CREATE TABLE IF NOT EXISTS public.prayer_times (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prayer_date DATE NOT NULL,
  prayer TEXT NOT NULL,
  prayer_time TIME NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (prayer_date, prayer)
);

CREATE TABLE IF NOT EXISTS public.prayer_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prayer_date DATE NOT NULL,
  prayer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sent_at TIMESTAMPTZ,
  group_results JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (prayer_date, prayer)
);

CREATE INDEX IF NOT EXISTS idx_prayer_times_lookup ON public.prayer_times (prayer_date, prayer);
CREATE INDEX IF NOT EXISTS idx_prayer_notifications_lookup ON public.prayer_notifications (prayer_date, prayer, status);

ALTER TABLE public.prayer_times ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prayer_notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read-write for prayer_times" ON public.prayer_times
  FOR ALL USING (true) WITH CHECK (true);

CREATE POLICY "Allow public read-write for prayer_notifications" ON public.prayer_notifications
  FOR ALL USING (true) WITH CHECK (true);`;

  const DOCTOR_CALLS_SQL = `-- Execute this script in your Supabase SQL Editor:
CREATE TABLE IF NOT EXISTS public.doctor_calls (
  id TEXT PRIMARY KEY,
  call_date TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  room TEXT NOT NULL,
  department TEXT NOT NULL,
  raw_department TEXT,
  patient_name TEXT,
  patient_barcode TEXT,
  admitting_physician TEXT,
  caller_name TEXT,
  dispatched_doctors JSONB DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'received',
  raw_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_doctor_calls_date ON public.doctor_calls (call_date);
CREATE INDEX IF NOT EXISTS idx_doctor_calls_dept ON public.doctor_calls (department);
CREATE INDEX IF NOT EXISTS idx_doctor_calls_status ON public.doctor_calls (status);

ALTER TABLE public.doctor_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public access to doctor_calls" ON public.doctor_calls FOR ALL USING (true) WITH CHECK (true);`;
  const [isCheckingAutomation, setIsCheckingAutomation] = useState(false);
  const [isSendingTestMessage, setIsSendingTestMessage] = useState(false);
  const [isConfiguringWebhook, setIsConfiguringWebhook] = useState(false);
  const [isSimulatingCall, setIsSimulatingCall] = useState(false);
  const [isTogglingPause, setIsTogglingPause] = useState(false);
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [isPollingQueue, setIsPollingQueue] = useState(false);

  // Helper: Hospital operational duty date in Africa/Cairo (before 08:00 AM belongs to previous day's roster)
  const getHospitalDutyDateClient = (date: Date = new Date()): string => {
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
  };

  // Custom Doctor Call Modal state
  const [showCustomCallModal, setShowCustomCallModal] = useState(false);
  const [customCallForm, setCustomCallForm] = useState({
    room: "",
    department: "General Surgery",
    date: getHospitalDutyDateClient(),
    patientName: "",
    patientBarcode: "",
    admittingPhysician: "",
    callerName: "Ward Nurse",
    notes: "",
    customMessage: "",
    isEditingMessageText: false
  });
  const [customCallPreview, setCustomCallPreview] = useState<{
    canonicalDepartment: string;
    callDate: string;
    activeShifts: string[];
    matchingDoctors: any[];
    allDepartmentDoctors: any[];
    isOffShiftCoverage: boolean;
    formattedMessage: string;
    targetGroupId?: string;
  } | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isSendingCustomCall, setIsSendingCustomCall] = useState(false);
  const [customCallSuccess, setCustomCallSuccess] = useState<string | null>(null);
  const [selectedCustomDoctorIds, setSelectedCustomDoctorIds] = useState<string[]>([]);

  const fetchCustomCallPreview = async (formOverride?: Partial<typeof customCallForm>, doctorIdsOverride?: string[]) => {
    const f = { ...customCallForm, ...(formOverride || {}) };
    const docIds = doctorIdsOverride !== undefined ? doctorIdsOverride : selectedCustomDoctorIds;
    setIsLoadingPreview(true);
    try {
      const res = await fetch("/api/doctor-calls/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: f.room || "N/A",
          department: f.department,
          date: f.date,
          patientName: f.patientName,
          patientBarcode: f.patientBarcode,
          admittingPhysician: f.admittingPhysician,
          callerName: f.callerName,
          notes: f.notes,
          customMessage: f.isEditingMessageText ? f.customMessage : "",
          selectedDoctorIds: docIds
        })
      });
      const json = await res.json();
      if (json.success) {
        setCustomCallPreview(json);
        setCustomCallForm(prev => ({
          ...prev,
          date: json.callDate || prev.date,
          customMessage: f.isEditingMessageText ? prev.customMessage : json.formattedMessage
        }));
      }
    } catch (err) {
      console.error("Error previewing custom call:", err);
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleSendCustomCall = async () => {
    if (!customCallForm.room.trim()) {
      toast.error("Room Required", "Please specify a Room or Bed number before dispatching.");
      return;
    }
    setIsSendingCustomCall(true);
    setCustomCallSuccess(null);
    try {
      const res = await fetch("/api/doctor-calls/send-custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: customCallForm.room.trim(),
          department: customCallForm.department,
          date: customCallForm.date,
          patientName: customCallForm.patientName.trim(),
          patientBarcode: customCallForm.patientBarcode.trim(),
          admittingPhysician: customCallForm.admittingPhysician.trim(),
          callerName: customCallForm.callerName.trim(),
          notes: customCallForm.notes.trim(),
          customMessage: customCallForm.customMessage.trim(),
          selectedDoctorIds: selectedCustomDoctorIds
        })
      });
      const json = await res.json();
      if (json.success) {
        setCustomCallSuccess(json.message || "Custom Doctor Call delivered successfully!");
        toast.success("Alert Dispatched", "Doctor Call message sent to WhatsApp group.");
        fetchDoctorCalls();
      } else {
        toast.error("Dispatch Failed", json.message || "Failed to dispatch WhatsApp message.");
      }
    } catch (err: any) {
      toast.error("Network Error", err?.message || "Failed to send custom doctor call.");
    } finally {
      setIsSendingCustomCall(false);
    }
  };



  // Inpatient Ward Doctor Calls data fetching & re-dispatch
  const fetchDoctorCalls = async () => {
    setLoadingDoctorCalls(true);
    try {
      const params = new URLSearchParams();
      if (callsDateFilter) params.append("date", callsDateFilter);
      if (callsDeptFilter && callsDeptFilter !== "All") params.append("department", callsDeptFilter);
      if (callsStatusFilter && callsStatusFilter !== "All") params.append("status", callsStatusFilter);
      if (callsSearch.trim()) params.append("search", callsSearch.trim());

      const res = await fetch(`/api/doctor-calls?${params.toString()}`, { cache: "no-store" });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setDoctorCalls(json.data);
      }
    } catch (err) {
      console.error("Failed to fetch doctor calls:", err);
    } finally {
      setLoadingDoctorCalls(false);
    }
  };

  const handleRedispatchCall = async (callId: string) => {
    setRedispatchingCallId(callId);
    setCallActionFeedback(null);
    try {
      const res = await fetch(`/api/doctor-calls/${encodeURIComponent(callId)}/redispatch`, { method: "POST" });
      const json = await res.json();
      setCallActionFeedback({
        id: callId,
        success: Boolean(json.success),
        message: json.message || (json.success ? "Re-dispatched successfully" : "Failed to re-dispatch")
      });
      fetchDoctorCalls();
    } catch (err: any) {
      setCallActionFeedback({
        id: callId,
        success: false,
        message: err?.message || "Failed to re-dispatch call"
      });
    } finally {
      setRedispatchingCallId(null);
    }
  };

  const fetchAutomationStatus = async () => {
    setIsCheckingAutomation(true);
    try {
      const res = await fetch("/api/doctor-calls/status", { cache: "no-store" });
      const json = await res.json();
      if (json.success && json.status) {
        setAutomationStatus(json.status);
      }
    } catch (err) {
      console.error("Failed to check automation status:", err);
    } finally {
      setIsCheckingAutomation(false);
    }
  };

  const handleTogglePauseAutomation = async () => {
    setIsTogglingPause(true);
    try {
      const res = await fetch("/api/doctor-calls/toggle-pause", { method: "POST" });
      const json = await res.json();
      if (json.success) {
        setCallActionFeedback({
          id: "pause_toggle",
          success: true,
          message: json.message
        });
        await fetchAutomationStatus();
        fetchDoctorCalls();
      }
    } catch (err: any) {
      setCallActionFeedback({
        id: "pause_toggle",
        success: false,
        message: err?.message || "Failed to toggle pause state"
      });
    } finally {
      setIsTogglingPause(false);
    }
  };

  const handleSendTestMessage = async () => {
    setIsSendingTestMessage(true);
    setCallActionFeedback(null);
    try {
      const res = await fetch("/api/doctor-calls/test-message", { method: "POST" });
      const json = await res.json();
      setCallActionFeedback({
        id: "test_msg",
        success: Boolean(json.success),
        message: json.message || (json.success ? "Test message delivered!" : "Failed to send test message")
      });
    } catch (err: any) {
      setCallActionFeedback({
        id: "test_msg",
        success: false,
        message: err?.message || "Error sending test message"
      });
    } finally {
      setIsSendingTestMessage(false);
    }
  };

  const handleConfigureWebhook = async () => {
    setIsConfiguringWebhook(true);
    setCallActionFeedback(null);
    try {
      const webhookUrl = `${window.location.origin}/api/whatsapp/webhook`;
      const res = await fetch("/api/doctor-calls/set-webhook-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhookUrl })
      });
      const json = await res.json();
      setCallActionFeedback({
        id: "webhook_config",
        success: Boolean(json.success),
        message: json.message || (json.success ? "Webhook URL configured in Green-API!" : "Failed to configure webhook")
      });
      await fetchAutomationStatus();
    } catch (err: any) {
      setCallActionFeedback({
        id: "webhook_config",
        success: false,
        message: err?.message || "Error setting Green-API webhook"
      });
    } finally {
      setIsConfiguringWebhook(false);
    }
  };

  const handleSimulateCall = async () => {
    setIsSimulatingCall(true);
    setCallActionFeedback(null);
    try {
      const res = await fetch("/api/doctor-calls/simulate-call", { method: "POST" });
      const json = await res.json();
      const statusResult = json.result?.callRecord?.status || "processed";
      setCallActionFeedback({
        id: "sim_call",
        success: Boolean(json.success && json.result?.handled),
        message: json.result?.handled
          ? `Simulation completed! Status: ${statusResult}. Checked record in calls table.`
          : `Simulation skipped: ${json.result?.reason || "Unknown reason"}`
      });
      fetchDoctorCalls();
    } catch (err: any) {
      setCallActionFeedback({
        id: "sim_call",
        success: false,
        message: err?.message || "Error simulating call"
      });
    } finally {
      setIsSimulatingCall(false);
    }
  };

  const fetchAuditLogs = async () => {
    try {
      const res = await fetch("/api/doctor-calls/audit-logs", { cache: "no-store" });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setAuditLogs(json.data);
      }
    } catch (_) {}
  };

  const handlePollQueue = async () => {
    setIsPollingQueue(true);
    try {
      const res = await fetch("/api/doctor-calls/poll", { method: "POST" });
      const json = await res.json();
      if (json.success) {
        if (json.polledCount > 0) {
          setCallActionFeedback({
            id: "poll_queue",
            success: true,
            message: `Fetched ${json.polledCount} notification(s) from Green-API queue (${json.handledCount} calls handled)!`
          });
          fetchDoctorCalls();
        } else {
          setCallActionFeedback({
            id: "poll_queue",
            success: true,
            message: "Green-API queue is empty. No new pending messages."
          });
        }
        fetchAuditLogs();
      }
    } catch (err: any) {
      setCallActionFeedback({
        id: "poll_queue",
        success: false,
        message: err?.message || "Failed to poll Green-API queue"
      });
    } finally {
      setIsPollingQueue(false);
    }
  };

  // Muslim Prayer Times Automation Handlers & Helpers
  const PRAYER_DISPLAY_MAP: Record<string, { ar: string; en: string; Icon: React.ComponentType<{ className?: string }> }> = {
    Fajr: { ar: "الفجر", en: "Fajr (Dawn)", Icon: Sunrise },
    Dhuhr: { ar: "الظهر", en: "Dhuhr (Noon)", Icon: Sun },
    Asr: { ar: "العصر", en: "Asr (Afternoon)", Icon: CloudSun },
    Maghrib: { ar: "المغرب", en: "Maghrib (Sunset)", Icon: Sunset },
    Isha: { ar: "العشاء", en: "Isha (Night)", Icon: Moon },
  };

  const getNextAlexandriaPrayer = (): { key: string; ar: string; time12: string; minutesLeft: number } | null => {
    if (!prayerStatus?.today?.times?.length || !prayerStatus?.cairo_time) return null;
    const [cH, cM] = prayerStatus.cairo_time.split(":").map((v) => parseInt(v, 10));
    if (isNaN(cH) || isNaN(cM)) return null;
    const nowMin = cH * 60 + cM;
    const order = ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"];
    for (const key of order) {
      const rec = prayerStatus.today.times.find((t) => t.prayer === key);
      if (!rec?.prayer_time) continue;
      const [pH, pM] = rec.prayer_time.split(":").map((v) => parseInt(v, 10));
      if (isNaN(pH) || isNaN(pM)) continue;
      const pMin = pH * 60 + pM;
      if (pMin >= nowMin) {
        return {
          key,
          ar: PRAYER_DISPLAY_MAP[key]?.ar || key,
          time12: formatPrayer12Hour(rec.prayer_time),
          minutesLeft: pMin - nowMin
        };
      }
    }
    return null;
  };

  const formatPrayer12Hour = (time24?: string): string => {
    if (!time24) return "--:--";
    const clean = time24.trim().split(" ")[0];
    const [hStr, mStr] = clean.split(":");
    let hour = parseInt(hStr, 10);
    if (isNaN(hour)) return time24;
    const min = (mStr || "00").substring(0, 2);
    const period = hour >= 12 ? "م" : "ص";
    hour = hour % 12;
    if (hour === 0) hour = 12;
    return `${String(hour).padStart(2, "0")}:${min} ${period}`;
  };

  const fetchPrayerStatus = async () => {
    setLoadingPrayerStatus(true);
    try {
      const res = await fetch("/api/prayer/status", { cache: "no-store" });
      const json = await res.json();
      setPrayerStatus((prev) => {
        if (!prev) {
          try {
            const cached = localStorage.getItem("elite_prayer_selected_groups");
            if (cached) {
              const parsed = JSON.parse(cached);
              if (Array.isArray(parsed) && json.available_groups && parsed.length !== json.available_groups.length) {
                return { ...json, selected_groups: parsed };
              }
            }
          } catch (_) {}
          return json;
        }
        // If the user is currently toggling group selection, preserve optimistic selection
        if (isUpdatingPrayerGroups) {
          return {
            ...json,
            selected_groups: prev.selected_groups,
          };
        }
        return json;
      });
    } catch (err) {
      console.error("Failed to fetch prayer status:", err);
    } finally {
      setLoadingPrayerStatus(false);
    }
  };

  const handleTogglePrayerPause = async () => {
    setIsTogglingPrayerPause(true);
    setPrayerActionFeedback(null);
    try {
      const res = await fetch("/api/prayer/toggle-pause", { method: "POST" });
      const json = await res.json();
      if (json.success) {
        setPrayerActionFeedback({
          type: "success",
          message: json.message || (json.isPaused ? "Prayer automation PAUSED" : "Prayer automation RESUMED"),
        });
        await fetchPrayerStatus();
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || "Failed to toggle pause state",
        });
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err?.message || "Failed to toggle pause state",
      });
    } finally {
      setIsTogglingPrayerPause(false);
    }
  };

  const handleTriggerPrayerFetch = async () => {
    setIsTriggeringPrayerFetch(true);
    setPrayerActionFeedback(null);
    try {
      const res = await fetch("/api/prayer/fetch-now", { method: "POST" });
      const json = await res.json();
      if (json.success || json.saved !== undefined) {
        setPrayerActionFeedback({
          type: "success",
          message: `Successfully fetched prayer times for Alexandria! (${json.saved ?? json.fetched ?? 0} records updated)`,
        });
        await fetchPrayerStatus();
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || "Failed to fetch prayer times",
        });
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err?.message || "Failed to trigger prayer times fetch",
      });
    } finally {
      setIsTriggeringPrayerFetch(false);
    }
  };

  const handleSendPrayerTest = async () => {
    setIsSendingPrayerTest(true);
    setPrayerActionFeedback(null);
    try {
      const res = await fetch("/api/prayer/test", { method: "POST" });
      const json = await res.json();
      if (json.success) {
        setPrayerActionFeedback({
          type: "success",
          message: `Test prayer notification delivered successfully to WhatsApp (${json.chatId || "Group"})!`,
        });
        await fetchPrayerStatus();
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || json.message || "Failed to send test prayer message",
        });
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err?.message || "Error sending test prayer notification",
      });
    } finally {
      setIsSendingPrayerTest(false);
    }
  };

  const refuseTooManyPrayerGroups = (count: number): boolean => {
    const max = prayerStatus?.max_selected_groups;
    if (!max || count <= max) return false;
    setPrayerActionFeedback({
      type: "error",
      message: `At most ${max} groups can get prayer messages, so that doctor calls are not delayed.`,
    });
    return true;
  };

  const handleTogglePrayerGroup = async (groupId: string) => {
    if (!prayerStatus) return;
    const current = prayerStatus.selected_groups || [];
    const isCurrentlySelected = current.includes(groupId);
    const newSelected = isCurrentlySelected
      ? current.filter((id) => id !== groupId)
      : [...current, groupId];
    if (!isCurrentlySelected && refuseTooManyPrayerGroups(newSelected.length)) return;

    // Optimistically update UI immediately
    setPrayerStatus((prev) => (prev ? { ...prev, selected_groups: newSelected } : prev));
    setIsUpdatingPrayerGroups(true);

    try {
      localStorage.setItem("elite_prayer_selected_groups", JSON.stringify(newSelected));
    } catch (_) {}

    try {
      const res = await fetch("/api/prayer/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedGroups: newSelected }),
      });
      const json = await res.json();
      if (json.success && Array.isArray(json.selectedGroups)) {
        setPrayerStatus((prev) => (prev ? { ...prev, selected_groups: json.selectedGroups } : prev));
        setPrayerActionFeedback({
          type: "success",
          message: isCurrentlySelected
            ? `Excluded group from prayer broadcasts.`
            : `Included group in prayer broadcasts.`,
        });
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || "Failed to update target groups",
        });
        await fetchPrayerStatus();
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err.message || "Failed to update target groups",
      });
      await fetchPrayerStatus();
    } finally {
      setIsUpdatingPrayerGroups(false);
    }
  };

  const handleSelectAllPrayerGroups = async (selectAll: boolean) => {
    if (!prayerStatus) return;
    const allGroupIds = (prayerStatus.available_groups || []).map((g) => g.id);
    const newSelected = selectAll ? allGroupIds : [];
    if (refuseTooManyPrayerGroups(newSelected.length)) return;

    setPrayerStatus((prev) => (prev ? { ...prev, selected_groups: newSelected } : prev));
    setIsUpdatingPrayerGroups(true);

    try {
      localStorage.setItem("elite_prayer_selected_groups", JSON.stringify(newSelected));
    } catch (_) {}

    try {
      const res = await fetch("/api/prayer/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedGroups: newSelected }),
      });
      const json = await res.json();
      if (json.success && Array.isArray(json.selectedGroups)) {
        setPrayerStatus((prev) => (prev ? { ...prev, selected_groups: json.selectedGroups } : prev));
        setPrayerActionFeedback({
          type: "success",
          message: selectAll
            ? "All WhatsApp groups marked for prayer notifications."
            : "All WhatsApp groups unmarked (excluded from prayer notifications).",
        });
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || "Failed to update groups",
        });
        await fetchPrayerStatus();
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err.message || "Failed to update groups",
      });
      await fetchPrayerStatus();
    } finally {
      setIsUpdatingPrayerGroups(false);
    }
  };

  const handleTestSpecificPrayerGroup = async (groupId: string) => {
    setTestingGroupId(groupId);
    setPrayerActionFeedback(null);
    try {
      const res = await fetch("/api/prayer/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: groupId }),
      });
      const json = await res.json();
      if (json.success) {
        setPrayerActionFeedback({
          type: "success",
          message: `Test prayer notification sent to ${json.chatId || groupId}!`,
        });
      } else {
        setPrayerActionFeedback({
          type: "error",
          message: json.error || "Failed to send test message to group",
        });
      }
    } catch (err: any) {
      setPrayerActionFeedback({
        type: "error",
        message: err.message || "Error sending test notification",
      });
    } finally {
      setTestingGroupId(null);
    }
  };

  // Duplicated IDs Management State
  const [dupSearch, setDupSearch] = useState("");
  const [dupDeptFilter, setDupDeptFilter] = useState("All");
  const [selectedDupItemKeys, setSelectedDupItemKeys] = useState<string[]>([]);

  // Persistent Doctor Database Management State
  const [fullDoctorList, setFullDoctorList] = useState<Doctor[]>([]);
  const [loadingDatabase, setLoadingDatabase] = useState(false);
  const [databaseError, setDatabaseError] = useState<string | null>(null);
  const [dbSearch, setDbSearch] = useState("");
  const [dbDeptFilter, setDbDeptFilter] = useState("All");
  const [selectedDbDoctorIds, setSelectedDbDoctorIds] = useState<string[]>([]);
  const [deleteModalState, setDeleteModalState] = useState<{
    isOpen: boolean;
    type: "single" | "batch";
    idToDelete?: string;
    nameToDelete?: string;
    doctorToDelete?: Doctor;
    errorMsg?: string;
  }>({ isOpen: false, type: "single" });
  const [isDeletingDoctor, setIsDeletingDoctor] = useState(false);
  const [confirmModalState, setConfirmModalState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmBtnText?: string;
    action: () => Promise<void>;
  }>({
    isOpen: false,
    title: "",
    message: "",
    confirmBtnText: "Confirm",
    action: async () => {}
  });
  const [isConfirmingAction, setIsConfirmingAction] = useState(false);
  const [isDoctorModalOpen, setIsDoctorModalOpen] = useState(false);
  const [doctorModalMode, setDoctorModalMode] = useState<"add" | "edit">("add");
  const [doctorFormData, setDoctorFormData] = useState({
    originalId: "",
    originalName: "",
    id: "",
    name: "",
    arabicName: "",
    department: "General",
    mobileNumber: ""
  });
  const [isSavingDoctor, setIsSavingDoctor] = useState(false);
  const [doctorSaveMsg, setDoctorSaveMsg] = useState("");
  const [isDownloadingDatabase, setIsDownloadingDatabase] = useState(false);

  // Global keyboard shortcuts (Escape, Cmd/Ctrl+K Command Palette) & click-outside autocomplete
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (isAdminAuthenticated) {
          e.preventDefault();
          setIsCommandPaletteOpen((prev) => !prev);
        }
        return;
      }

      if (e.key === "Escape") {
        if (isCommandPaletteOpen) {
          setIsCommandPaletteOpen(false);
          return;
        }
        if (showSuggestions) setShowSuggestions(false);
        if (showAdminLogin) {
          setShowAdminLogin(false);
          setAdminPasscode("");
          setAdminError("");
        }
        if (deleteConfirmId) {
          setDeleteConfirmId(null);
          setDeleteConfirmTimestamp("");
        }
        if (showResetConfirm) setShowResetConfirm(false);
        if (showWeeklyResetConfirm) setShowWeeklyResetConfirm(false);
        if (editingCheckedInDoctorId) setEditingCheckedInDoctorId(null);
        if (isDoctorModalOpen) setIsDoctorModalOpen(false);
        if (isCheckinModalOpen && !isSavingCheckinModal) setIsCheckinModalOpen(false);
        if (deleteModalState.isOpen && !isDeletingDoctor) {
          setDeleteModalState(prev => ({ ...prev, isOpen: false }));
        }
        if (confirmModalState.isOpen && !isConfirmingAction) {
          setConfirmModalState(prev => ({ ...prev, isOpen: false }));
        }
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [
    isAdminAuthenticated,
    isCommandPaletteOpen,
    showSuggestions,
    showAdminLogin,
    deleteConfirmId,
    showResetConfirm,
    showWeeklyResetConfirm,
    editingCheckedInDoctorId,
    isDoctorModalOpen,
    isCheckinModalOpen,
    isSavingCheckinModal,
    deleteModalState.isOpen,
    isDeletingDoctor,
    confirmModalState.isOpen,
    isConfirmingAction
  ]);

  // Auto-focus Check-In input when entering Daily Check-In mode
  useEffect(() => {
    if (!isAdminMode && checkinEntryMode === "daily" && !showAdminLogin && !submitSuccess) {
      const timer = setTimeout(() => {
        physicianInputRef.current?.focus();
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [isAdminMode, checkinEntryMode, showAdminLogin, submitSuccess]);

  const handleToggleSelectDoctor = (id: string) => {
    setSelectedDbDoctorIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllFilteredDoctors = () => {
    const filteredIds = filteredDbDoctors.map((d) => d.id);
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedDbDoctorIds.includes(id));
    if (allSelected) {
      setSelectedDbDoctorIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedDbDoctorIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const handleOpenSingleDeleteModal = (docOrId: Doctor | string) => {
    const doc = typeof docOrId === "object" ? docOrId : fullDoctorList.find((d) => d.id === docOrId);
    setDeleteModalState({
      isOpen: true,
      type: "single",
      idToDelete: doc ? doc.id : String(docOrId),
      nameToDelete: doc ? doc.name : undefined,
      doctorToDelete: doc,
      errorMsg: ""
    });
  };

  const handleOpenBatchDeleteModal = () => {
    if (selectedDbDoctorIds.length === 0) return;
    setDeleteModalState({
      isOpen: true,
      type: "batch",
      errorMsg: ""
    });
  };

  const handleConfirmDelete = async () => {
    setIsDeletingDoctor(true);
    setDeleteModalState((prev) => ({ ...prev, errorMsg: "" }));
    try {
      if (deleteModalState.type === "single" && deleteModalState.idToDelete) {
        const id = deleteModalState.idToDelete;
        const targetDoc = deleteModalState.doctorToDelete || fullDoctorList.find((d) => d.id === id);
        const targetName = targetDoc?.name || deleteModalState.nameToDelete;
        const nameParam = targetName ? `?name=${encodeURIComponent(targetName)}` : "";
        const res = await fetch(`/api/doctors/delete/${encodeURIComponent(id)}${nameParam}`, {
          method: "DELETE"
        });
        if (res.ok) {
          // Immediately remove ONLY this chosen doctor entry from UI
          setFullDoctorList((prev) => prev.filter((item) => {
            if (targetName) {
              return !(item.id === id && item.name === targetName);
            }
            return item.id !== id;
          }));
          await fetchFullDoctorsDatabase(true);
          toast.success("Physician Removed", `Doctor "${targetName || id}" deleted successfully.`);
          setDeleteModalState({ isOpen: false, type: "single" });
        } else {
          const data = await res.json().catch(() => ({}));
          setDeleteModalState((prev) => ({
            ...prev,
            errorMsg: data.error || "Failed to delete physician."
          }));
        }
      } else if (deleteModalState.type === "batch") {
        const count = selectedDbDoctorIds.length;
        const items = selectedDbDoctorIds.map((id) => {
          const doc = fullDoctorList.find((d) => d.id === id);
          return { id, name: doc?.name };
        });
        const res = await fetch("/api/doctors/delete-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: selectedDbDoctorIds, items })
        });
        if (res.ok) {
          const idSet = new Set(selectedDbDoctorIds);
          setFullDoctorList((prev) => prev.filter((item) => !idSet.has(item.id)));
          setSelectedDbDoctorIds([]);
          await fetchFullDoctorsDatabase(true);
          toast.success("Batch Delete Complete", `Removed ${count} physician(s) successfully.`);
          setDeleteModalState({ isOpen: false, type: "batch" });
        } else {
          const data = await res.json().catch(() => ({}));
          setDeleteModalState((prev) => ({
            ...prev,
            errorMsg: data.error || "Failed to delete selected physicians."
          }));
        }
      }
    } catch (err) {
      console.error("Delete error:", err);
      setDeleteModalState((prev) => ({
        ...prev,
        errorMsg: "Network error occurred while deleting."
      }));
    } finally {
      setIsDeletingDoctor(false);
    }
  };

  const fetchFullDoctorsDatabase = async (forceRefresh = false) => {
    setLoadingDatabase(true);
    setDatabaseError(null);
    try {
      // Allow Vercel Edge CDN caching on normal loads; bypass cache only on explicit refresh after admin mutations
      const url = forceRefresh ? `/api/doctors?refresh=true&_t=${Date.now()}` : "/api/doctors";
      const res = await fetch(
        url,
        forceRefresh ? { headers: { "Cache-Control": "no-cache", "Pragma": "no-cache" } } : undefined
      );
      if (res.ok) {
        const data = await res.json();
        const sorted = data.sort((a: Doctor, b: Doctor) => compareDoctorIds(a.id, b.id));
        setFullDoctorList(sorted);
      } else {
        const errMsg = `Failed to load doctors database (Status ${res.status})`;
        setDatabaseError(errMsg);
        toast.error("Database Error", errMsg);
      }
    } catch (err: any) {
      console.error("Error fetching full doctors database:", err);
      const msg = err instanceof Error ? err.message : "Connection failed";
      setDatabaseError(msg);
      toast.error("Network Error", "Unable to load physician database.");
    } finally {
      setLoadingDatabase(false);
    }
  };

  const handleOpenAddDoctor = () => {
    setDoctorModalMode("add");
    setDoctorFormData({
      originalId: "",
      originalName: "",
      id: "",
      name: "",
      arabicName: "",
      department: "General",
      mobileNumber: ""
    });
    setDoctorSaveMsg("");
    setIsDoctorModalOpen(true);
  };

  const handleOpenEditDoctor = (doc: Doctor) => {
    setDoctorModalMode("edit");
    setDoctorFormData({
      originalId: doc.id,
      originalName: doc.name,
      id: doc.id,
      name: doc.name,
      arabicName: doc.arabicName || doc.name,
      department: doc.department || "General",
      mobileNumber: doc.mobileNumber || ""
    });
    setDoctorSaveMsg("");
    setIsDoctorModalOpen(true);
  };

  const handleSaveDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doctorFormData.id.trim() || !doctorFormData.name.trim()) {
      setDoctorSaveMsg("Employee ID and English Name are required.");
      return;
    }
    setIsSavingDoctor(true);
    setDoctorSaveMsg("");
    try {
      const res = await fetch("/api/doctors/upsert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(doctorFormData)
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setDoctorSaveMsg("Physician saved successfully!");
        const cleanNewId = doctorFormData.id.trim().replace(/^(emp\.|emp)/i, "");
        const cleanOrigId = doctorFormData.originalId ? doctorFormData.originalId.trim().replace(/^(emp\.|emp)/i, "") : "";
        const origName = doctorFormData.originalName?.trim();
        const updatedDoc: Doctor = {
          id: cleanNewId,
          name: doctorFormData.name.trim(),
          arabicName: doctorFormData.arabicName.trim() || doctorFormData.name.trim(),
          department: doctorFormData.department.trim() || "General Surgery",
          mobileNumber: doctorFormData.mobileNumber.trim()
        };
        setFullDoctorList((prev) => {
          let replaced = false;
          const newList = prev.map((d) => {
            if ((cleanOrigId && d.id === cleanOrigId && (!origName || d.name === origName)) ||
                (!cleanOrigId && d.id === cleanNewId)) {
              replaced = true;
              return updatedDoc;
            }
            return d;
          });
          if (!replaced) {
            newList.push(updatedDoc);
          }
          return newList.sort((a, b) => compareDoctorIds(a.id, b.id));
        });
        await fetchFullDoctorsDatabase(true);
        await fetchCheckins();
        setTimeout(() => {
          setIsDoctorModalOpen(false);
          setDoctorSaveMsg("");
        }, 600);
      } else {
        setDoctorSaveMsg(data.error || "Failed to save physician.");
      }
    } catch (err) {
      setDoctorSaveMsg("Connection error while saving physician.");
    } finally {
      setIsSavingDoctor(false);
    }
  };

  const downloadPhysiciansDatabaseXLS = async () => {
    try {
      setIsDownloadingDatabase(true);
      let rawDoctors: Doctor[] = fullDoctorList;
      if (!rawDoctors || rawDoctors.length === 0) {
        const res = await fetch("/api/doctors");
        rawDoctors = res.ok ? await res.json() : [];
      }
      const doctors = [...rawDoctors]
        .map((doc) => {
          const cleanId = doc.id.replace(/^(emp\.|emp)/i, "").trim();
          if (cleanId === "347" || (doc.name && doc.name.toLowerCase().includes("kareem mohamed abdelkader"))) {
            return { ...doc, department: "Radiology" };
          }
          if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
            return { ...doc, department: "Nephrology" };
          }
          return doc;
        })
        .sort((a, b) => compareDoctorIds(a.id, b.id));

      const workbook = await createExcelWorkbook();
      const worksheet = workbook.addWorksheet("Physician Database", {
        views: [{ showGridLines: true }]
      });

      worksheet.columns = [
        { header: "Employee ID", key: "id", width: 18 },
        { header: "English Name", key: "name", width: 35 },
        { header: "Arabic Name (اسم الطبيب)", key: "arabicName", width: 35 },
        { header: "Specialty / Department", key: "department", width: 28 },
        { header: "Phone Number (رقم الهاتف)", key: "mobileNumber", width: 22 }
      ];

      const headerRow = worksheet.getRow(1);
      headerRow.height = 28;
      headerRow.eachCell((cell) => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF063B30" }
        };
        cell.font = {
          name: "Segoe UI",
          color: { argb: "FFFFFFFF" },
          bold: true,
          size: 11
        };
        cell.alignment = { vertical: "middle", horizontal: "center" };
      });

      doctors.forEach((doc) => {
        const row = worksheet.addRow({
          id: doc.id,
          name: doc.name,
          arabicName: doc.arabicName,
          department: doc.department,
          mobileNumber: doc.mobileNumber || ""
        });
        row.height = 22;
        row.eachCell((cell, colNumber) => {
          cell.font = {
            name: "Segoe UI",
            size: 10,
            bold: colNumber === 2 || colNumber === 3
          };
          cell.alignment = {
            vertical: "middle",
            horizontal: colNumber === 3 ? "right" : "left"
          };
          cell.border = {
            top: { style: "thin", color: { argb: "FFE0E0E0" } },
            left: { style: "thin", color: { argb: "FFE0E0E0" } },
            bottom: { style: "thin", color: { argb: "FFE0E0E0" } },
            right: { style: "thin", color: { argb: "FFE0E0E0" } }
          };
        });
      });

      const summaryRow = worksheet.addRow({
        id: "TOTAL",
        name: `${doctors.length} Physicians Registered`,
        arabicName: "",
        department: "",
        mobileNumber: ""
      });
      summaryRow.height = 24;
      summaryRow.eachCell((cell) => {
        cell.font = { name: "Segoe UI", bold: true, size: 10, color: { argb: "FF063B30" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F2EE" } };
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const dateStr = new Date().toISOString().split("T")[0];
      link.download = `Physicians_Database_${dateStr}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("Database Exported", "Physicians database spreadsheet downloaded successfully.");
    } catch (err) {
      console.error("Error exporting database:", err);
      toast.error("Export Failed", "Failed to export physicians database.");
    } finally {
      setIsDownloadingDatabase(false);
    }
  };

  const filteredDbDoctors = React.useMemo(() => {
    return fullDoctorList
      .filter((doc) => {
        const searchLower = dbSearch.trim();
        let matchesSearch = true;
        if (searchLower) {
          const normQuery = normalizeArabic(searchLower.toLowerCase());
          const normId = doc.id.toLowerCase();
          const normName = doc.name.toLowerCase();
          const normAra = normalizeArabic(doc.arabicName || "");
          const normMob = doc.mobileNumber || "";

          const terms = normQuery.split(/\s+/).filter(Boolean);
          matchesSearch = terms.every(term => 
            normId.includes(term) ||
            normName.includes(term) ||
            normAra.includes(term) ||
            normMob.includes(term)
          );
        }

        const matchesDept = dbDeptFilter === "All" || doc.department === dbDeptFilter;
        const hasPhone = Boolean(doc.mobileNumber && doc.mobileNumber.trim() && doc.mobileNumber.trim().toLowerCase() !== "n/a");
        const matchesPhone =
          dbPhoneFilter === "all" ||
          (dbPhoneFilter === "has_phone" && hasPhone) ||
          (dbPhoneFilter === "missing_phone" && !hasPhone);
        return matchesSearch && matchesDept && matchesPhone;
      })
      .sort((a, b) => compareDoctorIds(a.id, b.id));
  }, [fullDoctorList, dbSearch, dbDeptFilter, dbPhoneFilter]);

  const duplicateGroups = React.useMemo(() => {
    const map: Record<string, Doctor[]> = {};
    fullDoctorList.forEach((doc) => {
      const normId = doc.id.trim().replace(/^(emp\.|emp)/i, "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!normId) return;
      if (!map[normId]) map[normId] = [];
      map[normId].push(doc);
    });

    return Object.entries(map)
      .filter(([_, list]) => list.length > 1)
      .map(([normId, doctors]) => ({
        normId,
        displayId: doctors[0].id,
        doctors
      }));
  }, [fullDoctorList]);

  const filteredDuplicateGroups = React.useMemo(() => {
    return duplicateGroups.filter((group) => {
      if (dupDeptFilter !== "All" && !group.doctors.some((d) => d.department === dupDeptFilter)) {
        return false;
      }
      if (!dupSearch.trim()) return true;
      const q = dupSearch.toLowerCase().trim();
      return (
        group.displayId.toLowerCase().includes(q) ||
        group.normId.includes(q) ||
        group.doctors.some(
          (d) =>
            d.name.toLowerCase().includes(q) ||
            d.arabicName.toLowerCase().includes(q) ||
            d.department.toLowerCase().includes(q) ||
            (d.mobileNumber && d.mobileNumber.includes(q))
        )
      );
    });
  }, [duplicateGroups, dupSearch, dupDeptFilter]);

  const handleToggleSelectDupItem = (doc: Doctor) => {
    const key = `${doc.id}___${doc.name}`;
    setSelectedDupItemKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleSelectAllGroupDupItems = (groupDoctors: Doctor[]) => {
    const keys = groupDoctors.map((d) => `${d.id}___${d.name}`);
    const allSelected = keys.every((k) => selectedDupItemKeys.includes(k));
    if (allSelected) {
      setSelectedDupItemKeys((prev) => prev.filter((k) => !keys.includes(k)));
    } else {
      setSelectedDupItemKeys((prev) => Array.from(new Set([...prev, ...keys])));
    }
  };

  const handleKeepOnlyThisDoctor = (keepDoc: Doctor, groupDocs: Doctor[]) => {
    const docsToDelete = groupDocs.filter((d) => d.name !== keepDoc.name || d.id !== keepDoc.id);
    if (docsToDelete.length === 0) return;

    setConfirmModalState({
      isOpen: true,
      title: "Keep Record & Remove Duplicates",
      message: `Are you sure you want to keep "${keepDoc.name}" and remove the ${docsToDelete.length} other record(s) sharing ID "${keepDoc.id}" from the database?`,
      confirmBtnText: "Keep This & Remove Others",
      action: async () => {
        setIsDeletingDoctor(true);
        try {
          const res = await fetch("/api/doctors/delete-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items: docsToDelete.map((d) => ({ id: d.id, name: d.name })) })
          });
          if (res.ok) {
            await fetchFullDoctorsDatabase(true);
            toast.success("Duplicate Records Cleaned", "Retained designated doctor and removed duplicates.");
          } else {
            const data = await res.json().catch(() => ({}));
            toast.error("Operation Failed", data.error || "Failed to delete duplicate records.");
          }
        } catch (err: any) {
          console.error("Keep doctor error:", err);
          toast.error("Network Error", "Failed to delete duplicate records. Check connection.");
        } finally {
          setIsDeletingDoctor(false);
        }
      }
    });
  };

  const handleDeleteSingleDupDoctor = (doc: Doctor) => {
    setConfirmModalState({
      isOpen: true,
      title: "Delete Duplicate Record",
      message: `Are you sure you want to delete physician "${doc.name}" (ID: ${doc.id}) from the database?`,
      confirmBtnText: "Delete Record",
      action: async () => {
        setIsDeletingDoctor(true);
        try {
          const res = await fetch(`/api/doctors/delete/${encodeURIComponent(doc.id)}?name=${encodeURIComponent(doc.name)}`, {
            method: "DELETE"
          });
          if (res.ok) {
            setFullDoctorList((prev) => prev.filter((item) => !(item.id === doc.id && item.name === doc.name)));
            await fetchFullDoctorsDatabase(true);
            toast.success("Physician Removed", `Deleted ${doc.name} from the database.`);
          } else {
            const data = await res.json().catch(() => ({}));
            toast.error("Delete Failed", data.error || "Failed to delete doctor.");
          }
        } catch (err: any) {
          console.error("Delete error:", err);
          toast.error("Network Error", "Failed to delete doctor. Check connection.");
        } finally {
          setIsDeletingDoctor(false);
        }
      }
    });
  };

  const handleBatchDeleteSelectedDupItems = () => {
    if (selectedDupItemKeys.length === 0) return;
    const itemsToDelete = selectedDupItemKeys.map((key) => {
      const [id, name] = key.split("___");
      return { id, name };
    });

    setConfirmModalState({
      isOpen: true,
      title: "Batch Delete Selected Duplicates",
      message: `Are you sure you want to delete ${itemsToDelete.length} selected duplicate record(s) from the database?`,
      confirmBtnText: `Delete ${itemsToDelete.length} Selected`,
      action: async () => {
        setIsDeletingDoctor(true);
        try {
          const res = await fetch("/api/doctors/delete-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items: itemsToDelete })
          });
          if (res.ok) {
            setSelectedDupItemKeys([]);
            await fetchFullDoctorsDatabase(true);
            toast.success("Batch Delete Complete", `Removed ${itemsToDelete.length} selected duplicate record(s).`);
          } else {
            const data = await res.json().catch(() => ({}));
            toast.error("Batch Delete Failed", data.error || "Failed to delete selected duplicate records.");
          }
        } catch (err: any) {
          console.error("Batch delete error:", err);
          toast.error("Network Error", "Failed to delete selected duplicate records.");
        } finally {
          setIsDeletingDoctor(false);
        }
      }
    });
  };

  const handleEditCheckedInPhone = (id: string, currentPhone: string) => {
    setEditingCheckedInDoctorId(id);
    setEditingCheckedInPhone(currentPhone);
  };

  const handleSaveCheckedInPhone = async () => {
    if (!editingCheckedInDoctorId) return;
    setIsUpdatingCheckedInPhone(true);
    try {
      const res = await fetch(`/api/checkins/${encodeURIComponent(editingCheckedInDoctorId)}/phone`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mobileNumber: editingCheckedInPhone,
          date: rosterDateFilter || undefined
        })
      });
      if (res.ok) {
        // Refresh checkins and historical date view
        fetchCheckins();
        fetchRosterDates();
        if (rosterDateFilter) {
          fetchCheckinsForDate(rosterDateFilter);
        }
        fetchFullDoctorsDatabase(true);
        setEditingCheckedInDoctorId(null);
        toast.success("Phone Updated", "Doctor phone number saved across all sheets.");
      } else {
        const err = await res.json();
        toast.error("Update Failed", err.error || "Failed to update phone number.");
      }
    } catch (err: any) {
      console.error("Error updating phone number:", err);
      toast.error("Network Error", "Failed to update phone number. Check connection.");
    } finally {
      setIsUpdatingCheckedInPhone(false);
    }
  };

  // Persistent Doctor Directory states
  const [directorySearch, setDirectorySearch] = useState("");
  const [directorySuggestions, setDirectorySuggestions] = useState<Doctor[]>([]);
  const [selectedDirectoryDoctor, setSelectedDirectoryDoctor] = useState<Doctor | null>(null);
  const [directoryPhoneInput, setDirectoryPhoneInput] = useState("");
  const [isSavingDirectoryPhone, setIsSavingDirectoryPhone] = useState(false);
  const [directoryMessage, setDirectoryMessage] = useState("");

  // Fast client-side doctor search matching server.ts normalization (eliminates per-keystroke Vercel API calls)
  const searchLocalDoctors = (rawQuery: string, maxResults = 20): Doctor[] => {
    const cleanQuery = rawQuery.trim().toLowerCase();
    if (!cleanQuery || fullDoctorList.length === 0) return [];
    const normAr = (t: string) =>
      (t || "")
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, "")
        .replace(/[أإآٱ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
        .replace(/ؤ/g, "و")
        .replace(/ئ/g, "ي")
        .replace(/ء/g, "")
        .replace(/\s+/g, " ");
    const normIdFn = (id: string) => (id || "").trim().toLowerCase().replace(/^emp\./, "").replace(/^emp/, "");
    const normQuery = normAr(cleanQuery);
    const normIdQuery = normIdFn(cleanQuery);
    const terms = normQuery.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];

    const scored: { doc: Doctor; score: number }[] = [];
    for (let i = 0; i < fullDoctorList.length; i++) {
      const doc = fullDoctorList[i];
      const nId = normIdFn(doc.id);
      const nName = (doc.name || "").trim().toLowerCase().replace(/\s+/g, " ");
      const nAra = normAr(doc.arabicName || "");
      const nDept = (doc.department || "").trim().toLowerCase();
      const nMob = (doc.mobileNumber || "").trim().toLowerCase();

      const matchesAll = terms.every(
        (term) =>
          nId.includes(term) ||
          nName.includes(term) ||
          nAra.includes(term) ||
          nDept.includes(term) ||
          nMob.includes(term)
      );
      if (!matchesAll && !(normIdQuery && nId === normIdQuery)) continue;

      let score = 100;
      if (normIdQuery && nId === normIdQuery) score += 1000;
      else if (normIdQuery && nId.startsWith(normIdQuery)) score += 500;
      else if (normIdQuery && nId.includes(normIdQuery)) score += 200;
      if (nName === normQuery || nAra === normQuery) score += 400;
      else if (nName.startsWith(normQuery) || nAra.startsWith(normQuery)) score += 300;
      scored.push({ doc, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxResults).map((s) => s.doc);
  };

  // Handle searching directory doctors (local-first with server fallback if directory not loaded yet)
  useEffect(() => {
    const q = directorySearch.trim();
    if (!q) {
      setDirectorySuggestions([]);
      return;
    }
    if (fullDoctorList.length > 0) {
      setDirectorySuggestions(searchLocalDoctors(q, 20));
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/doctors/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = await res.json();
          setDirectorySuggestions(data);
        }
      } catch (err) {
        console.error("Error searching directory:", err);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [directorySearch, fullDoctorList]);

  const handleSelectDirectoryDoctor = (doc: Doctor) => {
    setSelectedDirectoryDoctor(doc);
    setDirectoryPhoneInput(doc.mobileNumber || "");
    setDirectorySearch("");
    setDirectorySuggestions([]);
    setDirectoryMessage("");
  };

  const handleSaveDirectoryPhone = async () => {
    if (!selectedDirectoryDoctor) return;
    setIsSavingDirectoryPhone(true);
    setDirectoryMessage("");
    try {
      const res = await fetch("/api/doctors/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: selectedDirectoryDoctor.id,
          mobileNumber: directoryPhoneInput
        })
      });
      if (res.ok) {
        setDirectoryMessage("Saved successfully to database!");
        // Update local object of selected doctor
        setSelectedDirectoryDoctor({
          ...selectedDirectoryDoctor,
          mobileNumber: directoryPhoneInput
        });
        // Refresh active roster too
        fetchCheckins();
        if (rosterDateFilter) {
          fetchCheckinsForDate(rosterDateFilter);
        }
      } else {
        const err = await res.json();
        setDirectoryMessage(err.error || "Failed to save.");
      }
    } catch (err) {
      console.error("Error saving persistent phone:", err);
      setDirectoryMessage("Error saving. Check connection.");
    } finally {
      setIsSavingDirectoryPhone(false);
    }
  };

  // Initial load of doctors database and checkins on mount
  useEffect(() => {
    fetchCheckins();
    fetchFullDoctorsDatabase();
    fetchRosterDates();
  }, []);

  // Fetch and live-sync current checkins ONLY when on the Roster tab (polls every 60s when visible)
  useEffect(() => {
    if (!isAdminAuthenticated || adminTab !== "roster") return;

    const refreshRoster = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchCheckins();
      if (rosterDateFilter) {
        fetchCheckinsForDate(rosterDateFilter, true);
      }
    };

    fetchCheckins();
    if (fullDoctorList.length === 0) {
      fetchFullDoctorsDatabase();
    }
    fetchRosterDates();
    if (rosterDateFilter) {
      fetchCheckinsForDate(rosterDateFilter, true);
    }

    const intervalId = setInterval(refreshRoster, 60000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshRoster();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isAdminAuthenticated, adminTab, rosterDateFilter]);

  // Live-sync Inpatient Doctor Calls when on "calls" tab (polls every 30s when visible)
  // Note: 24/7 Green-API call ingestion is handled by instant webhooks + quotaExceeded recovery + Supabase pg_cron 2-min failsafe
  useEffect(() => {
    if (!isAdminAuthenticated || adminTab !== "calls") return;

    const refreshCallsTab = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchDoctorCalls();
      fetchAuditLogs();
    };

    fetchDoctorCalls();
    fetchAutomationStatus();
    fetchAuditLogs();

    const intervalId = setInterval(refreshCallsTab, 30000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshCallsTab();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isAdminAuthenticated, adminTab, callsDateFilter, callsDeptFilter, callsStatusFilter, callsSearch]);

  // Live-sync Prayer Status when on "prayer" tab (polls every 5 minutes when visible; countdown runs locally)
  useEffect(() => {
    if (!isAdminAuthenticated || adminTab !== "prayer") return;

    const refreshPrayerTab = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchPrayerStatus();
    };

    fetchPrayerStatus();
    const intervalId = setInterval(refreshPrayerTab, 300000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshPrayerTab();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isAdminAuthenticated, adminTab]);

  // Auto-lookup doctor as they type and fetch autocomplete suggestions (local-first in 0ms; falls back to API only if directory not yet loaded)
  useEffect(() => {
    const query = inputId.trim();
    if (!query) {
      setFoundDoctor(null);
      setIsManualReg(false);
      setSearched(false);
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    // If the input already matches the found doctor's details, do not re-trigger lookup
    if (foundDoctor && (
      foundDoctor.id.toLowerCase() === query.toLowerCase() ||
      foundDoctor.name.toLowerCase() === query.toLowerCase() ||
      foundDoctor.arabicName.toLowerCase() === query.toLowerCase()
    )) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    // Fast path: search in-memory fullDoctorList with ZERO Vercel invocations
    if (fullDoctorList.length > 0) {
      const localMatches = searchLocalDoctors(query, 20).filter((d: any) =>
        d.isActive !== false && (!d.department || (CANONICAL_SPECIALTIES as readonly string[]).includes(d.department))
      );
      setSuggestions(localMatches);
      setShowSuggestions(localMatches.length > 0);

      const normQ = query.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "");
      const exactMatch = localMatches.find(
        (d) =>
          d.id.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "") === normQ ||
          d.name.toLowerCase() === query.toLowerCase() ||
          (d.arabicName && d.arabicName.toLowerCase() === query.toLowerCase())
      );
      if (exactMatch) {
        setFoundDoctor(exactMatch);
        setIsManualReg(false);
        setSearched(true);
        setErrorMessage("");
        if (exactMatch.id.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "") === normQ) {
          setSuggestions([]);
          setShowSuggestions(false);
        }
      }
      return;
    }

    const timer = setTimeout(async () => {
      try {
        // 1. Fetch autocomplete suggestions as they type
        const searchRes = await fetch(`/api/doctors/search?q=${encodeURIComponent(query)}`);
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          const activeResults = (searchData || []).filter((d: any) => 
            d.isActive !== false && (!d.department || (CANONICAL_SPECIALTIES as readonly string[]).includes(d.department))
          );
          setSuggestions(activeResults);
          setShowSuggestions(activeResults.length > 0);
        }

        // 2. Check exact doctor lookup
        const res = await fetch(`/api/doctors/${encodeURIComponent(query)}`);
        if (res.ok) {
          const data = await res.json();
          if (data.found && data.doctor && data.doctor.isActive !== false && (!data.doctor.department || (CANONICAL_SPECIALTIES as readonly string[]).includes(data.doctor.department))) {
            const normQ = query.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "");
            const isExactMatch =
              data.doctor.id.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "") === normQ ||
              data.doctor.name.toLowerCase() === query.toLowerCase() ||
              (data.doctor.arabicName && data.doctor.arabicName.toLowerCase() === query.toLowerCase());
            if (isExactMatch) {
              setFoundDoctor(data.doctor);
              setIsManualReg(false);
              setSearched(true);
              setErrorMessage("");
              if (data.doctor.id.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "") === normQ) {
                setSuggestions([]);
                setShowSuggestions(false);
              }
            }
          }
        }
      } catch (err) {
        console.error("Auto-lookup error:", err);
      }
    }, 150);

    return () => clearTimeout(timer);
  }, [inputId, fullDoctorList]);

  // Fetch check-ins list from Express backend
  const fetchCheckins = async () => {
    setLoadingCheckins(true);
    setCheckinsError(null);
    try {
      const res = await fetch("/api/checkins");
      if (res.ok) {
        const data = await res.json();
        setCheckins(data);
      } else {
        const errorText = `Failed to load check-ins (Status: ${res.status})`;
        setCheckinsError(errorText);
        toast.error("Roster Error", errorText);
      }
    } catch (err: any) {
      console.error("Error fetching checkins:", err);
      const msg = err instanceof Error ? err.message : "Connection failed";
      setCheckinsError(msg);
      toast.error("Network Error", "Unable to load active roster. Please check connection.");
    } finally {
      setLoadingCheckins(false);
      setHasLoadedCheckins(true);
    }
  };

  // Fetch list of available roster dates with doctor/department counts
  const fetchRosterDates = async () => {
    try {
      const res = await fetch("/api/checkins/dates");
      if (res.ok) {
        const data = await res.json();
        if (data.activeTodayDate) {
          setActiveTodaySheetDate(data.activeTodayDate);
        }
        if (Array.isArray(data.dates)) {
          setRosterDatesList(data.dates);
        }
      }
    } catch (err) {
      console.error("Error fetching roster dates:", err);
    }
  };

  // Fetch check-ins for a specific historical or today date ("YYYY-MM-DD")
  const fetchCheckinsForDate = async (dateStr: string, silent = false) => {
    if (!dateStr) return;
    if (!silent) setLoadingDateCheckins(true);
    setCheckinsError(null);
    try {
      const res = await fetch(`/api/checkins/by-date?date=${encodeURIComponent(dateStr)}`);
      if (res.ok) {
        const data = await res.json();
        setDateCheckins(Array.isArray(data.checkins) ? data.checkins : []);
      } else {
        const err = await res.json().catch(() => ({}));
        const errorText = err.error || `Failed to load check-ins for ${dateStr}`;
        setCheckinsError(errorText);
        if (!silent) toast.error("Date Roster Error", errorText);
      }
    } catch (err: any) {
      console.error("Error fetching checkins for date:", err);
      if (!silent) toast.error("Network Error", `Unable to load roster for ${dateStr}.`);
    } finally {
      if (!silent) setLoadingDateCheckins(false);
    }
  };

  // Helper to shift a YYYY-MM-DD date string by +/- days
  const shiftIsoDateByDays = (isoDate: string, deltaDays: number): string => {
    const baseStr = isoDate || activeTodaySheetDate || new Date().toISOString().split("T")[0];
    const [y, m, d] = baseStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays, 12, 0, 0));
    return dt.toISOString().split("T")[0];
  };

  // Autocomplete search inside Add/Edit Check-In Modal (local-first with server fallback)
  useEffect(() => {
    const q = checkinModalSearch.trim();
    if (!q) {
      setCheckinModalSuggestions([]);
      return;
    }
    if (fullDoctorList.length > 0) {
      setCheckinModalSuggestions(searchLocalDoctors(q, 20));
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/doctors/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = await res.json();
          setCheckinModalSuggestions(Array.isArray(data) ? data : []);
        }
      } catch (err) {
        console.error("Error searching doctors for modal:", err);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [checkinModalSearch, fullDoctorList]);

  // Open modal to add a doctor check-in to the currently viewed date (or today)
  const handleOpenAddCheckinModal = () => {
    const defaultDate = rosterDateFilter || activeTodaySheetDate || new Date().toISOString().split("T")[0];
    setCheckinModalMode("add");
    setCheckinModalSearch("");
    setCheckinModalSuggestions([]);
    setCheckinFormData({
      originalId: "",
      originalDate: defaultDate,
      originalTimestamp: "",
      id: "",
      doctorName: "",
      doctorArabicName: "",
      department: adminDeptFilter !== "All" ? adminDeptFilter : "Internal Medicine",
      shifts: ["Morning shift"],
      mobileNumber: "",
      date: defaultDate,
      syncMasterProfile: true
    });
    setIsCheckinModalOpen(true);
  };

  // Open modal to edit an existing doctor check-in on the currently viewed date (or today)
  const handleOpenEditCheckinModal = (c: CheckIn) => {
    const enriched = enrichCheckInClient(c);
    const currentViewDate = rosterDateFilter || activeTodaySheetDate || new Date().toISOString().split("T")[0];
    setCheckinModalMode("edit");
    setCheckinModalSearch("");
    setCheckinModalSuggestions([]);
    setCheckinFormData({
      originalId: enriched.id,
      originalDate: currentViewDate,
      originalTimestamp: c.timestamp || "",
      id: enriched.id,
      doctorName: enriched.doctorName || "",
      doctorArabicName: enriched.doctorArabicName || "",
      department: enriched.department || "Internal Medicine",
      shifts: Array.isArray(enriched.shifts) && enriched.shifts.length > 0 ? [...enriched.shifts] : ["Morning shift"],
      mobileNumber: enriched.mobileNumber && enriched.mobileNumber !== "N/A" ? enriched.mobileNumber : "",
      date: currentViewDate,
      syncMasterProfile: true
    });
    setIsCheckinModalOpen(true);
  };

  // Select a doctor from the master database search inside Add/Edit Check-In Modal
  const handleSelectDoctorForCheckinModal = (doc: Doctor) => {
    setCheckinFormData((prev) => ({
      ...prev,
      id: doc.id,
      doctorName: doc.name,
      doctorArabicName: doc.arabicName || doc.name,
      department: doc.department || prev.department,
      mobileNumber: doc.mobileNumber && doc.mobileNumber !== "N/A" ? doc.mobileNumber : prev.mobileNumber
    }));
    setCheckinModalSearch("");
    setCheckinModalSuggestions([]);
  };

  // Toggle shift selection inside Add/Edit Check-In Modal
  const handleToggleCheckinModalShift = (shiftId: string) => {
    setCheckinFormData((prev) => {
      const exists = prev.shifts.includes(shiftId);
      if (exists) {
        return { ...prev, shifts: prev.shifts.filter((s) => s !== shiftId) };
      }
      return { ...prev, shifts: [...prev.shifts, shiftId] };
    });
  };

  // Submit Add or Edit Check-In Modal
  const handleSaveCheckinModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkinFormData.id.trim()) {
      toast.error("Validation Error", "Please enter a valid Physician Employee ID.");
      return;
    }
    if (!checkinFormData.doctorName.trim() && !checkinFormData.doctorArabicName.trim()) {
      toast.error("Validation Error", "Please enter the Physician Name (English or Arabic).");
      return;
    }
    if (!checkinFormData.department) {
      toast.error("Validation Error", "Please select a Clinical Specialty / Department.");
      return;
    }
    if (checkinFormData.shifts.length === 0) {
      toast.error("Validation Error", "Please select at least one shift.");
      return;
    }
    if (!checkinFormData.date) {
      toast.error("Validation Error", "Please select a valid Sheet Date (YYYY-MM-DD).");
      return;
    }

    setIsSavingCheckinModal(true);
    try {
      const isEdit = checkinModalMode === "edit";
      const res = await fetch("/api/checkins/by-date", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          originalId: isEdit ? checkinFormData.originalId : undefined,
          originalDate: isEdit ? checkinFormData.originalDate : undefined,
          originalTimestamp: isEdit ? checkinFormData.originalTimestamp : undefined,
          id: checkinFormData.id.trim(),
          doctorName: checkinFormData.doctorName.trim() || checkinFormData.doctorArabicName.trim(),
          doctorArabicName: checkinFormData.doctorArabicName.trim() || checkinFormData.doctorName.trim(),
          department: checkinFormData.department,
          shifts: checkinFormData.shifts,
          mobileNumber: checkinFormData.mobileNumber.trim(),
          date: checkinFormData.date,
          syncMasterProfile: checkinFormData.syncMasterProfile
        })
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        toast.success(
          isEdit ? "Check-In Updated" : "Doctor Added to Date",
          data.message || `Doctor ${checkinFormData.id} saved for ${checkinFormData.date} and synced across all sheets.`
        );
        setIsCheckinModalOpen(false);
        // Refresh all states so Today, Selected Date, Dates List, and Master Database stay in sync
        await Promise.all([
          fetchCheckins(),
          fetchRosterDates(),
          fetchFullDoctorsDatabase(true),
          rosterDateFilter ? fetchCheckinsForDate(rosterDateFilter) : Promise.resolve()
        ]);
        // If user edited/added to a different date while in date mode, or if they want to view that date:
        if (rosterDateFilter && checkinFormData.date !== rosterDateFilter) {
          fetchCheckinsForDate(checkinFormData.date);
        }
      } else {
        toast.error("Save Failed", data.error || "Failed to save check-in for the selected date.");
      }
    } catch (err: any) {
      console.error("Error saving check-in modal:", err);
      toast.error("Network Error", "Unable to save check-in changes. Please check connection.");
    } finally {
      setIsSavingCheckinModal(false);
    }
  };

  // Auto-search or click search handler
  const handleSearchDoctor = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const query = inputId.trim();
    if (!query) {
      setSearchFieldError("Enter an employee ID or name.");
      physicianInputRef.current?.focus();
      return;
    }

    setSearchFieldError("");
    setErrorMessage("");
    setSubmitSuccess(null);

    const isExactDoctorMatch = (doc: Doctor, rawQuery: string) => {
      const q = rawQuery.trim().toLowerCase();
      const normQ = q.replace(/^emp\./, "").replace(/^emp/, "");
      const normDocId = doc.id.toLowerCase().replace(/^emp\./, "").replace(/^emp/, "");
      return (
        normDocId === normQ ||
        doc.name.toLowerCase() === q ||
        (!!doc.arabicName && doc.arabicName.toLowerCase() === q)
      );
    };
    
    try {
      const res = await fetch(`/api/doctors/${encodeURIComponent(query)}`);
      if (!res.ok) {
        setErrorMessage(`Server error: Status ${res.status} (${res.statusText || "Error"}). Please contact support.`);
        setSearched(true);
        setFoundDoctor(null);
        return;
      }
      const data = await res.json();
      
      if (
        data.found &&
        data.doctor &&
        data.doctor.isActive !== false &&
        (!data.doctor.department || (CANONICAL_SPECIALTIES as readonly string[]).includes(data.doctor.department)) &&
        isExactDoctorMatch(data.doctor, query)
      ) {
        setSearched(true);
        setFoundDoctor(data.doctor);
        setIsManualReg(false);
        setSuggestions([]);
        setShowSuggestions(false);
        // Reset manual form fields
        setManualName("");
        setManualArabicName("");
        setManualDept("");
        return;
      }

      // Partial query or not exact match: show suggestion list if any matches exist
      let activeResults: Doctor[] = [];
      try {
        const searchRes = await fetch(`/api/doctors/search?q=${encodeURIComponent(query)}`);
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          activeResults = (searchData || []).filter(
            (d: any) =>
              d.isActive !== false &&
              (!d.department || (CANONICAL_SPECIALTIES as readonly string[]).includes(d.department))
          );
        }
      } catch {
        // Fallback to existing suggestions if search endpoint fails
        activeResults = suggestions;
      }

      if (activeResults.length > 0) {
        setSuggestions(activeResults);
        setShowSuggestions(true);
        setActiveSuggestionIdx(0);
        setFoundDoctor(null);
        setIsManualReg(false);
        setSearched(false);
        setSearchFieldError("Pick a doctor from the list.");
        physicianInputRef.current?.focus();
      } else {
        setSearched(true);
        setFoundDoctor(null);
        // Suggest manual registration
        setIsManualReg(true);
      }
    } catch (err) {
      console.error("Error looking up doctor:", err);
      setErrorMessage(`Connection error: ${err instanceof Error ? err.message : String(err)}. Please try again.`);
    }
  };

  // Clean form and reset states to allow next check-in
  const handleResetForm = () => {
    if (submitResetTimerRef.current) {
      clearTimeout(submitResetTimerRef.current);
      submitResetTimerRef.current = null;
    }
    setInputId("");
    setSearched(false);
    setFoundDoctor(null);
    setIsManualReg(false);
    setManualName("");
    setManualArabicName("");
    setManualDept("");
    setSelectedShifts([]);
    setErrorMessage("");
    setSearchFieldError("");
    setSubmitSuccess(null);
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestionIdx(0);
    setTimeout(() => physicianInputRef.current?.focus(), 60);
  };

  // Toggle 24-hour full duty (all 3 shifts) in 1 tap
  const handleToggle24HourDuty = () => {
    setErrorMessage("");
    if (selectedShifts.length === 3) {
      setSelectedShifts([]);
    } else {
      setSelectedShifts(["Morning shift", "Evening shift", "Night shift"]);
    }
  };

  // Handle shifts checkbox select
  const handleToggleShift = (shiftId: string) => {
    setErrorMessage("");
    if (selectedShifts.includes(shiftId)) {
      setSelectedShifts(selectedShifts.filter(s => s !== shiftId));
    } else {
      if (selectedShifts.length >= 3) {
        setErrorMessage("You can select a maximum of 3 shifts.");
        return;
      }
      setSelectedShifts([...selectedShifts, shiftId]);
    }
  };

  // Submit doctor check-in to server
  const handleSubmitCheckin = async () => {
    setErrorMessage("");
    const trimmedId = inputId.trim();
    if (!trimmedId) {
      setErrorMessage("Please enter your Employee ID first.");
      return;
    }
    
    // Check validation
    if (selectedShifts.length === 0) {
      setErrorMessage("Please select at least 1 shift.");
      return;
    }

    setSubmitting(true);

    let finalId = "";
    let finalName = "";
    let finalArabicName = "";
    let finalDept = "";

    try {
      let currentDoctor = foundDoctor;
      let currentIsManual = isManualReg;

      // If we haven't loaded a doctor profile yet, perform an on-the-fly check
      if (!currentDoctor && !currentIsManual) {
        const lookupRes = await fetch(`/api/doctors/${encodeURIComponent(trimmedId)}`);
        if (lookupRes.ok) {
          const lookupData = await lookupRes.json();
          if (lookupData.found) {
            currentDoctor = lookupData.doctor;
            setFoundDoctor(lookupData.doctor);
            setSearched(true);
          } else {
            currentIsManual = true;
            setIsManualReg(true);
            setSearched(true);
            setSubmitting(false);
            setErrorMessage("Physician ID not found. Please fill in your name and choose department below to register.");
            return;
          }
        } else {
          setErrorMessage(`Server lookup failed: Status ${lookupRes.status} (${lookupRes.statusText || "Error"}). Please try entering your details manually.`);
          setSearched(true);
          setIsManualReg(true); // fall back to manual registration so the user is not blocked!
          setSubmitting(false);
          return;
        }
      }

      if (currentIsManual) {
        if (!manualName.trim() || !manualArabicName.trim() || !manualDept) {
          setErrorMessage("Please fill in your name in English, Arabic, and choose your Department.");
          setSubmitting(false);
          return;
        }
        finalId = trimmedId;
        finalName = manualName.trim();
        finalArabicName = manualArabicName.trim();
        finalDept = manualDept;
      } else if (currentDoctor) {
        finalId = currentDoctor.id;
        finalName = currentDoctor.name;
        finalArabicName = currentDoctor.arabicName;
        finalDept = currentDoctor.department;
      } else {
        setErrorMessage("No physician profile loaded. Please input your ID.");
        setSubmitting(false);
        return;
      }

      const res = await fetch("/api/checkins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: finalId,
          doctorName: finalName,
          doctorArabicName: finalArabicName,
          department: finalDept,
          shifts: selectedShifts
        })
      });

      const data = await res.json();
      setSubmitting(false);

      if (res.ok) {
        setSubmitSuccess(data.checkIn);
        fetchCheckins();
        // Play success and after 5 seconds clear the form automatically for the next physician
        if (submitResetTimerRef.current) {
          clearTimeout(submitResetTimerRef.current);
        }
        submitResetTimerRef.current = setTimeout(() => {
          handleResetForm();
        }, 5000);
      } else {
        setErrorMessage(data.error || "An error occurred during check-in.");
      }
    } catch (err) {
      setSubmitting(false);
      setErrorMessage("Server error. Please verify connection.");
    }
  };

  // Delete a single checkin (admin panel) - triggers custom dialog modal
  const handleDeleteCheckin = (id: string, timestamp?: string) => {
    setDeleteConfirmId(id);
    setDeleteConfirmTimestamp(timestamp || "");
  };

  const confirmDeleteCheckin = async () => {
    if (!deleteConfirmId) return;
    setIsDeletingCheckin(true);
    const targetId = deleteConfirmId;
    const targetTimestamp = deleteConfirmTimestamp;
    const prevCheckins = [...checkins];
    const prevDateCheckins = [...dateCheckins];
    // Optimistic UI update: instantly remove from list
    if (rosterDateFilter) {
      setDateCheckins((prev) => prev.filter((c) => c.id !== targetId));
    } else {
      setCheckins((prev) => prev.filter((c) => c.id !== targetId));
    }
    try {
      const params = new URLSearchParams();
      if (rosterDateFilter) params.set("date", rosterDateFilter);
      if (targetTimestamp) params.set("timestamp", targetTimestamp);
      const queryString = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/checkins/${encodeURIComponent(targetId)}${queryString}`, {
        method: "DELETE"
      });
      if (res.ok) {
        toast.success(
          "Check-In Removed",
          rosterDateFilter
            ? `Doctor check-in removed from ${rosterDateFilter} across all sheets.`
            : "Doctor check-in deleted from the active roster and sheets."
        );
        fetchCheckins();
        fetchRosterDates();
        if (rosterDateFilter) {
          fetchCheckinsForDate(rosterDateFilter, true);
        }
      } else {
        const data = await res.json().catch(() => ({}));
        // Revert optimistic update
        setCheckins(prevCheckins);
        setDateCheckins(prevDateCheckins);
        toast.error("Delete Failed", data.error || "Failed to delete check-in.");
      }
    } catch (err: any) {
      console.error("Error deleting checkin:", err);
      // Revert optimistic update
      setCheckins(prevCheckins);
      setDateCheckins(prevDateCheckins);
      toast.error("Network Error", "Unable to delete check-in. Please check connection.");
    } finally {
      setIsDeletingCheckin(false);
      setDeleteConfirmId(null);
      setDeleteConfirmTimestamp("");
    }
  };

  // Clear all check-ins (admin panel) - triggers custom dialog modal
  const handleClearAllCheckins = () => {
    setShowResetConfirm(true);
  };

  const confirmClearAllCheckins = async () => {
    setIsClearingAllCheckins(true);
    try {
      const res = await fetch("/api/checkins/clear", {
        method: "POST"
      });
      if (res.ok) {
        setCheckins([]);
        toast.success("Roster Reset", "All daily check-ins cleared successfully.");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error("Reset Failed", data.error || "Failed to clear check-ins.");
      }
    } catch (err: any) {
      console.error("Error clearing checkins:", err);
      toast.error("Network Error", "Unable to clear check-ins. Please check connection.");
    } finally {
      setIsClearingAllCheckins(false);
      setShowResetConfirm(false);
    }
  };

  // Clear monthly cumulative check-ins database
  const handleClearMonthlyCheckins = () => {
    setShowMonthlyResetConfirm(true);
  };
  const handleClearWeeklyCheckins = handleClearMonthlyCheckins;

  const confirmClearMonthlyCheckins = async () => {
    setIsClearingMonthlyCheckins(true);
    try {
      const res = await fetch("/api/checkins/clear-monthly", {
        method: "POST"
      });
      if (res.ok) {
        toast.success("Monthly Database Cleared", "Cumulative 30-day check-ins database cleared.");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error("Clear Failed", data.error || "Failed to clear monthly check-ins.");
      }
    } catch (err: any) {
      console.error("Error clearing monthly checkins:", err);
      toast.error("Network Error", "Unable to clear monthly check-ins.");
    } finally {
      setIsClearingMonthlyCheckins(false);
      setShowMonthlyResetConfirm(false);
    }
  };
  const confirmClearWeeklyCheckins = confirmClearMonthlyCheckins;

  // Helper to fetch SVG from Node.js backend using backend parameters and rasterize to PNG base64 for Excel embedding
  const fetchHeaderImageBase64 = async (
    dateStr?: string,
    weekdayStr?: string,
    titleStr?: string,
    englishWeekdayStr?: string,
    options?: { autoReset?: boolean; cutoff?: string; nextDay?: boolean }
  ): Promise<string> => {
    try {
      const params = new URLSearchParams();
      if (dateStr) params.set("date", dateStr);
      if (weekdayStr) params.set("day", weekdayStr);
      if (titleStr) params.set("title", titleStr);
      if (englishWeekdayStr) params.set("englishWeekday", englishWeekdayStr);
      if (options?.autoReset !== undefined) params.set("autoReset", String(options.autoReset));
      else params.set("autoReset", "true");
      if (options?.cutoff) params.set("cutoff", options.cutoff);
      if (options?.nextDay !== undefined) params.set("nextDay", String(options.nextDay));
      params.set("w", "1200");
      params.set("h", "150");

      const endpoint = `/api/sheet-header.svg?${params.toString()}`;
      const res = await fetch(endpoint);
      if (!res.ok) throw new Error("Failed to fetch header SVG");
      const svgText = await res.text();

      return await new Promise<string>((resolve) => {
        try {
          const img = new Image();
          const svgBlob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
          const url = URL.createObjectURL(svgBlob);
          const timer = setTimeout(() => {
            URL.revokeObjectURL(url);
            resolve("");
          }, 3500);

          img.onload = () => {
            clearTimeout(timer);
            try {
              const canvas = document.createElement("canvas");
              // 2x scale for sharp retina render in Excel
              canvas.width = 2400;
              canvas.height = 300;
              const ctx = canvas.getContext("2d");
              if (!ctx) {
                URL.revokeObjectURL(url);
                resolve("");
                return;
              }
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              URL.revokeObjectURL(url);
              const dataUrl = canvas.toDataURL("image/png");
              resolve(dataUrl.replace(/^data:image\/png;base64,/, ""));
            } catch {
              URL.revokeObjectURL(url);
              resolve("");
            }
          };
          img.onerror = () => {
            clearTimeout(timer);
            URL.revokeObjectURL(url);
            resolve("");
          };
          img.src = url;
        } catch {
          resolve("");
        }
      });
    } catch (err) {
      console.warn("Could not generate header image from backend SVG:", err);
      return "";
    }
  };

  // Helper to apply header banner image, merged title, and table headers to any Excel worksheet
  const applySheetHeaderToWorksheet = (
    worksheet: any,
    workbook: any,
    headerBase64: string,
    titleText: string
  ) => {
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
    titleCell.value = titleText;
    titleCell.font = { name: "Segoe UI", size: 16, bold: true, color: { argb: "FF063B30" } };
    titleCell.alignment = { horizontal: "center", vertical: "middle" };

    if (headerBase64) {
      try {
        const imgId = workbook.addImage({
          base64: headerBase64,
          extension: "png"
        });
        worksheet.addImage(imgId, "A1:F5");
      } catch (err) {
        console.warn("Error embedding header image into sheet:", err);
      }
    }

    worksheet.getRow(6).height = 10;

    const headerRow = worksheet.getRow(7);
    headerRow.height = 32;
    headerRow.values = ["ID", "Timestamp", "Arabic name", "Speciality", "shift", "Phone Number"];
    headerRow.eachCell((cell: any) => {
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
  };

  // Helper to dynamically enrich check-in with authoritative physician details (Arabic name and phone)
  const enrichCheckInClient = (c: CheckIn): CheckIn => {
    if (!c) return c;
    const cleanId = c.id.trim().replace(/^(emp\.|emp)/i, "");
    const doc = fullDoctorList.find(d => 
      d.id.toLowerCase() === cleanId.toLowerCase() || 
      d.name.toLowerCase() === c.doctorName.toLowerCase()
    );
    const hasArabic = (s?: string) => Boolean(s && /[\u0600-\u06FF]/.test(s));
    let arabName = c.doctorArabicName;
    if (doc?.arabicName && hasArabic(doc.arabicName) && (!hasArabic(arabName) || arabName.toLowerCase() === c.doctorName.toLowerCase())) {
      arabName = doc.arabicName;
    }
    let mob = c.mobileNumber;
    if ((!mob || mob === "N/A" || mob === "undefined") && doc?.mobileNumber) {
      mob = doc.mobileNumber;
    }
    let dept = doc?.department || c.department;
    if (cleanId === "347" || (c.doctorName && c.doctorName.toLowerCase().includes("kareem mohamed abdelkader"))) {
      dept = "Radiology";
    } else if (NEPHROLOGY_DOCTOR_IDS.has(cleanId)) {
      dept = "Nephrology";
    }
    return {
      ...c,
      id: cleanId,
      doctorName: doc?.name || c.doctorName,
      doctorArabicName: arabName || c.doctorArabicName,
      department: dept,
      mobileNumber: mob || "N/A"
    };
  };

  // Download Cumulative Monthly Excel Sheet (30-day rolling attendance roster with sub-sheets per weekday date)
  const downloadMonthlyCSVReport = async () => {
    setIsDownloadingMonthly(true);
    try {
      const res = await fetch("/api/monthly-checkins");
      if (!res.ok) {
        toast.error("Fetch Failed", "Failed to fetch cumulative monthly data.");
        return;
      }
      const monthlyData: CheckIn[] = await res.json();
      if (monthlyData.length === 0) {
        // Create an empty template sheet so it's always ready to download at any time!
        const workbook = await createExcelWorkbook();
        const nowEgypt = new Date();
        const egyptHourStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
        const egyptMinStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", minute: "numeric" });
        const egyptHour = parseInt(egyptHourStr, 10) || 0;
        const egyptMin = parseInt(egyptMinStr, 10) || 0;
        const isPastReset = egyptHour > 18 || (egyptHour === 18 && egyptMin >= 30);
        const d = new Date(nowEgypt);
        if (isPastReset) {
          d.setDate(d.getDate() + 1);
        }
        const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", weekday: "long" }).format(d);
        const dateStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
        const arabicWeekday = new Intl.DateTimeFormat("ar-EG", { timeZone: "Africa/Cairo", weekday: "long" }).format(d);
        const formattedDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
        const sheetName = `${weekday} ${dateStr}`;
        const worksheet = workbook.addWorksheet(sheetName, {
          views: [{ showGridLines: true }]
        });
        const headerBase64 = await fetchHeaderImageBase64(formattedDate, arabicWeekday, undefined, weekday);
        applySheetHeaderToWorksheet(worksheet, workbook, headerBase64, `الأطباء المتواجدين عن يوم ${arabicWeekday} ${formattedDate}`);

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `Monthly_Cumulative_Roster_${dateStr}.xlsx`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        return;
      }

      // Helper to format timestamp: M/D/YY HH:MM
      const formatTimestampStr = (timestampStr: string) => {
        const d = new Date(timestampStr);
        const month = d.getMonth() + 1;
        const day = d.getDate();
        const year = String(d.getFullYear()).slice(-2);
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        return `${month}/${day}/${year} ${hours}:${minutes}`;
      };

      // Helper to format weekday date tab name strictly in Egypt (Africa/Cairo) timezone with 7 PM transition rule to prevent UTC splits
      const getSheetName = (timestampStr: string) => {
        try {
          const d = new Date(timestampStr);
          // Determine the local hour in Egypt
          const hourStr = d.toLocaleTimeString("en-US", {
            timeZone: "Africa/Cairo",
            hour: "numeric",
            hour12: false
          });
          const hour = parseInt(hourStr, 10) || 0;

          // Shift by 1 day if hour is >= 19 (7 PM Egypt Time)
          const targetDate = new Date(d);
          if (hour >= 19) {
            targetDate.setDate(targetDate.getDate() + 1);
          }

          const weekdayFormatter = new Intl.DateTimeFormat("en-US", {
            timeZone: "Africa/Cairo",
            weekday: "long"
          });
          const dateFormatter = new Intl.DateTimeFormat("en-US", {
            timeZone: "Africa/Cairo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
          });
          const weekday = weekdayFormatter.format(targetDate);
          
          const parts = dateFormatter.formatToParts(targetDate);
          const year = parts.find(p => p.type === "year")?.value || "";
          const month = parts.find(p => p.type === "month")?.value || "";
          const day = parts.find(p => p.type === "day")?.value || "";
          
          const dateStr = `${year}-${month}-${day}`;
          return `${weekday} ${dateStr}`;
        } catch (err) {
          console.error("Error formatting Egypt sheet name:", err);
          const d = new Date(timestampStr);
          const weekday = d.toLocaleDateString("en-US", { weekday: "long" });
          const year = d.getFullYear();
          const month = String(d.getMonth() + 1).padStart(2, "0");
          const day = String(d.getDate()).padStart(2, "0");
          return `${weekday} ${year}-${month}-${day}`;
        }
      };

      // Group monthly data by weekday date (tab name)
      const groupedByDate: { [key: string]: CheckIn[] } = {};
      monthlyData.forEach((c) => {
        const sheetName = getSheetName(c.timestamp);
        if (!groupedByDate[sheetName]) {
          groupedByDate[sheetName] = [];
        }
        groupedByDate[sheetName].push(c);
      });

      // Sort sheet names chronologically (based on the first checkin's timestamp in each group)
      const sortedSheetNames = Object.keys(groupedByDate).sort((a, b) => {
        const dateA = groupedByDate[a][0]?.timestamp || "";
        const dateB = groupedByDate[b][0]?.timestamp || "";
        return new Date(dateA).getTime() - new Date(dateB).getTime();
      });

      const workbook = await createExcelWorkbook();

      // For every sheet/weekday date, construct following the day sheet template
      for (const sheetName of sortedSheetNames) {
        const dayCheckins = groupedByDate[sheetName];

        const worksheet = workbook.addWorksheet(sheetName, {
          views: [{ showGridLines: true }]
        });

        // Determine specific Egypt date and weekday for this sub-sheet with 7 PM transition rule
        const sampleTimestamp = dayCheckins[0]?.timestamp || "";
        let tabTargetDate = new Date();
        if (sampleTimestamp) {
          const parsedD = new Date(sampleTimestamp);
          const hourStr = parsedD.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
          const hour = parseInt(hourStr, 10) || 0;
          tabTargetDate = new Date(parsedD);
          if (hour >= 19) tabTargetDate.setDate(tabTargetDate.getDate() + 1);
        }
        const tabArabicWeekday = new Intl.DateTimeFormat("ar-EG", { timeZone: "Africa/Cairo", weekday: "long" }).format(tabTargetDate);
        const tabEnglishWeekday = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", weekday: "long" }).format(tabTargetDate);
        const tabFormattedDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(tabTargetDate);
        const tabTitle = `الأطباء المتواجدين عن يوم ${tabArabicWeekday} ${tabFormattedDate}`;

        // Fetch header SVG from Node.js backend using backend parameters and embed into worksheet
        const headerBase64 = await fetchHeaderImageBase64(tabFormattedDate, tabArabicWeekday, undefined, tabEnglishWeekday);
        applySheetHeaderToWorksheet(worksheet, workbook, headerBase64, tabTitle);

        // Group check-ins under this day by department (Speciality) after authoritative enrichment
        const enrichedDayCheckins = dayCheckins.map((c) => enrichCheckInClient(c));
        const groupedByDept: { [key: string]: CheckIn[] } = {};
        enrichedDayCheckins.forEach((c) => {
          if (!groupedByDept[c.department]) {
            groupedByDept[c.department] = [];
          }
          groupedByDept[c.department].push(c);
        });

        let currentRowNum = 8;

        Object.keys(groupedByDept).forEach((dept) => {
          // Add Specialty separator row
          const separatorRow = worksheet.getRow(currentRowNum);
          separatorRow.height = 26;
          
          // Merge columns 1 to 6
          worksheet.mergeCells(currentRowNum, 1, currentRowNum, 6);
          
          const firstCell = separatorRow.getCell(1);
          firstCell.value = `■ ${dept} ■`;
          
          // Soft mint separator background (#A7F3D0) from the SVG header palette
          const separatorColor = "FFA7F3D0"; 
          
          separatorRow.eachCell((cell) => {
            cell.font = {
              name: "Segoe UI",
              color: { argb: "FF063B30" },
              bold: true,
              size: 11
            };
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: separatorColor }
            };
            cell.alignment = {
              horizontal: "center",
              vertical: "middle"
            };
            cell.border = {
              top: { style: "thin", color: { argb: "FF6EE7B7" } },
              left: { style: "thin", color: { argb: "FF6EE7B7" } },
              bottom: { style: "thin", color: { argb: "FF6EE7B7" } },
              right: { style: "thin", color: { argb: "FF6EE7B7" } }
            };
          });

          currentRowNum++;

          // Add doctor rows under this specialty
          groupedByDept[dept].forEach((c, idx) => {
            const enriched = enrichCheckInClient(c);
            const row = worksheet.getRow(currentRowNum);
            row.height = 22;

            const timestampFormatted = formatTimestampStr(enriched.timestamp);
            const shiftsFormatted = formatShiftsForDisplay(enriched.shifts);

            row.values = [
              enriched.id,
              timestampFormatted,
              enriched.doctorArabicName,
              enriched.department,
              shiftsFormatted,
              enriched.mobileNumber || "N/A"
            ];

            // Zebra striping - alternating white and soft light-mint tint #F0FDF9 from the SVG header
            const isEven = idx % 2 === 0;
            const rowBgColor = isEven ? "FFFFFFFF" : "FFF0FDF9";

            row.eachCell((cell, colNumber) => {
              cell.font = {
                name: "Segoe UI",
                color: { argb: "FF063B30" },
                bold: colNumber !== 2, // All text bolded except dates (col 2 Timestamp)
                size: 10
              };
              cell.fill = {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: rowBgColor }
              };
              cell.alignment = {
                horizontal: "center",
                vertical: "middle"
              };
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
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Monthly_Cumulative_Roster_${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success("Monthly Roster Exported", "30-day cumulative roster sheet downloaded successfully.");
    } catch (err) {
      console.error("Error exporting monthly excel:", err);
      toast.error("Export Failed", "Failed to export styled monthly Excel sheet.");
    } finally {
      setIsDownloadingMonthly(false);
    }
  };
  const downloadWeeklyCSVReport = downloadMonthlyCSVReport;

  // Admin & Coordinator login handler
  const handleAdminLogin = (e: React.FormEvent) => {
    e.preventDefault();
    setAdminError("");
    const pin = adminPasscode.trim();
    if (pin === "Mohanad") {
      setAdminRole("admin");
      setIsAdminAuthenticated(true);
      setIsAdminMode(true);
      setShowAdminLogin(false);
      setAdminPasscode("");
      fetchFullDoctorsDatabase(true);
    } else if (pin.toLowerCase() === "coordinator") {
      setAdminRole("coordinator");
      setIsAdminAuthenticated(true);
      setAdminTab("database");
      setIsAdminMode(true);
      fetchFullDoctorsDatabase(true);
      setShowAdminLogin(false);
      setAdminPasscode("");
    } else {
      setAdminError("Invalid admin or coordinator passcode.");
    }
  };

  // Active check-ins list for the Roster tab (either the selected historical date or live today)
  const activeRosterCheckins = rosterDateFilter ? dateCheckins : checkins;

  // Download Excel Sheet (.xlsx) with separators and custom color theme matching the template
  const downloadCSVReport = async () => {
    if (activeRosterCheckins.length === 0) {
      toast.warning("No Check-Ins", "No check-ins available to export for the selected date.");
      return;
    }

    setIsDownloadingDaily(true);
    // Group check-ins by department (Speciality) after authoritative enrichment
    const enrichedCheckins = activeRosterCheckins.map((c) => enrichCheckInClient(c));
    const grouped: { [key: string]: CheckIn[] } = {};
    enrichedCheckins.forEach((c) => {
      if (!grouped[c.department]) {
        grouped[c.department] = [];
      }
      grouped[c.department].push(c);
    });

    // Helper to format timestamp: M/D/YY HH:MM
    const formatTimestamp = (timestampStr: string) => {
      const d = new Date(timestampStr);
      const month = d.getMonth() + 1;
      const day = d.getDate();
      const year = String(d.getFullYear()).slice(-2);
      const hours = String(d.getHours()).padStart(2, '0');
      const minutes = String(d.getMinutes()).padStart(2, '0');
      return `${month}/${day}/${year} ${hours}:${minutes}`;
    };

    const workbook = await createExcelWorkbook();
    const worksheet = workbook.addWorksheet("Roster Report", {
      views: [{ showGridLines: true }]
    });

    let d: Date;
    if (rosterDateFilter && /^\d{4}-\d{2}-\d{2}$/.test(rosterDateFilter)) {
      d = new Date(`${rosterDateFilter}T10:00:00.000Z`);
    } else {
      const nowEgypt = new Date();
      const egyptHourStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
      const egyptMinStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", minute: "numeric" });
      const egyptHour = parseInt(egyptHourStr, 10) || 0;
      const egyptMin = parseInt(egyptMinStr, 10) || 0;
      const isPastReset = egyptHour > 18 || (egyptHour === 18 && egyptMin >= 30);
      d = new Date(nowEgypt);
      if (isPastReset) {
        d.setDate(d.getDate() + 1);
      }
    }

    const arabicWeekday = new Intl.DateTimeFormat("ar-EG", {
      timeZone: "Africa/Cairo",
      weekday: "long"
    }).format(d);
    const englishWeekday = new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Cairo",
      weekday: "long"
    }).format(d);
    const formattedDate = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Cairo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(d);
    const targetIsoDate = rosterDateFilter && /^\d{4}-\d{2}-\d{2}$/.test(rosterDateFilter)
      ? rosterDateFilter
      : new Intl.DateTimeFormat("en-CA", {
          timeZone: "Africa/Cairo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit"
        }).format(d);
    const dailyTitle = `الأطباء المتواجدين عن يوم ${arabicWeekday} ${formattedDate}`;

    // Fetch header SVG from Node.js backend using backend parameters and embed into worksheet
    const headerBase64 = await fetchHeaderImageBase64(formattedDate, arabicWeekday, undefined, englishWeekday, { autoReset: !rosterDateFilter });
    applySheetHeaderToWorksheet(worksheet, workbook, headerBase64, dailyTitle);

    let currentRowNum = 8;

    // Process each department
    Object.keys(grouped).forEach((dept) => {
      // Add Specialty separator row
      const separatorRow = worksheet.getRow(currentRowNum);
      separatorRow.height = 26;
      
      // Merge columns 1 to 6
      worksheet.mergeCells(currentRowNum, 1, currentRowNum, 6);
      
      const firstCell = separatorRow.getCell(1);
      firstCell.value = `■ ${dept} ■`;
      
      // Soft mint separator background (#A7F3D0) from the SVG header palette
      const separatorColor = "FFA7F3D0"; 
      
      separatorRow.eachCell((cell) => {
        cell.font = {
          name: "Segoe UI",
          color: { argb: "FF063B30" },
          bold: true,
          size: 11
        };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: separatorColor }
        };
        cell.alignment = {
          horizontal: "center",
          vertical: "middle"
        };
        cell.border = {
          top: { style: "thin", color: { argb: "FF6EE7B7" } },
          left: { style: "thin", color: { argb: "FF6EE7B7" } },
          bottom: { style: "thin", color: { argb: "FF6EE7B7" } },
          right: { style: "thin", color: { argb: "FF6EE7B7" } }
        };
      });

      currentRowNum++;

      // Add doctor rows under this specialty
      grouped[dept].forEach((c, idx) => {
        const enriched = enrichCheckInClient(c);
        const row = worksheet.getRow(currentRowNum);
        row.height = 22;

        const timestampFormatted = formatTimestamp(enriched.timestamp);
        const shiftsFormatted = formatShiftsForDisplay(enriched.shifts);

        row.values = [
          enriched.id,
          timestampFormatted,
          enriched.doctorArabicName,
          enriched.department,
          shiftsFormatted,
          enriched.mobileNumber || "N/A"
        ];

        // Zebra striping - alternating white and soft light-mint tint #F0FDF9 from the SVG header
        const isEven = idx % 2 === 0;
        const rowBgColor = isEven ? "FFFFFFFF" : "FFF0FDF9";

        row.eachCell((cell, colNumber) => {
          cell.font = {
            name: "Segoe UI",
            color: { argb: "FF063B30" },
            bold: colNumber !== 2, // All text bolded except dates (col 2 Timestamp)
            size: 10
          };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: rowBgColor }
          };
          cell.alignment = {
            horizontal: "center",
            vertical: "middle"
          };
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

    try {
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Physician_Checkins_${targetIsoDate}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success("Daily Roster Exported", `Styled physician check-in spreadsheet (${targetIsoDate}) downloaded successfully.`);
    } catch (err) {
      console.error("Error exporting styled excel:", err);
      toast.error("Export Failed", "Failed to export styled Excel sheet. Please try again.");
    } finally {
      setIsDownloadingDaily(false);
    }
  };

  const handleSendWhatsAppSheet = async () => {
    if (isSendingWhatsApp) return;
    setIsSendingWhatsApp(true);
    try {
      // 1. Calculate Egypt date parameters matching the selected date or live daily sheet
      let d: Date;
      if (rosterDateFilter && /^\d{4}-\d{2}-\d{2}$/.test(rosterDateFilter)) {
        d = new Date(`${rosterDateFilter}T10:00:00.000Z`);
      } else {
        const nowEgypt = new Date();
        const egyptHourStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", hour: "numeric", hour12: false });
        const egyptMinStr = nowEgypt.toLocaleTimeString("en-US", { timeZone: "Africa/Cairo", minute: "numeric" });
        const egyptHour = parseInt(egyptHourStr, 10) || 0;
        const egyptMin = parseInt(egyptMinStr, 10) || 0;
        const isPastReset = egyptHour > 18 || (egyptHour === 18 && egyptMin >= 30);
        d = new Date(nowEgypt);
        if (isPastReset) {
          d.setDate(d.getDate() + 1);
        }
      }

      const arabicWeekday = new Intl.DateTimeFormat("ar-EG", {
        timeZone: "Africa/Cairo",
        weekday: "long"
      }).format(d);
      const englishWeekday = new Intl.DateTimeFormat("en-US", {
        timeZone: "Africa/Cairo",
        weekday: "long"
      }).format(d);
      const formattedDate = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Cairo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(d);
      const targetIsoDate = rosterDateFilter && /^\d{4}-\d{2}-\d{2}$/.test(rosterDateFilter)
        ? rosterDateFilter
        : new Intl.DateTimeFormat("en-CA", {
            timeZone: "Africa/Cairo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
          }).format(d);

      // 2. Fetch the SVG header from Node.js backend parameters and render into high-res PNG
      let headerBase64 = "";
      try {
        headerBase64 = await fetchHeaderImageBase64(
          formattedDate,
          arabicWeekday,
          undefined,
          englishWeekday,
          { autoReset: !rosterDateFilter }
        );
      } catch (err) {
        console.warn("Could not generate canvas header image:", err);
      }

      // 3. Dispatch to backend with headerBase64 included
      const res = await fetch("/api/whatsapp/send-daily-sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          headerBase64,
          targetDate: targetIsoDate
        })
      });

      const rawText = await res.text();
      let data: any = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        const cleanMsg = rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
        throw new Error(`Server returned (${res.status} ${res.statusText}): ${cleanMsg || "Invalid response format"}`);
      }

      if (!res.ok || !data.success) {
        throw new Error(data.message || data.error || "Failed to send to WhatsApp");
      }
      toast.success("WhatsApp Sheet Delivered", data.message || "Daily sheet successfully sent to the WhatsApp group!");
    } catch (err: any) {
      console.error("Error sending daily sheet to WhatsApp:", err);
      toast.error("WhatsApp Delivery Failed", err.message || "Please check Green-API credentials in your environment.");
    } finally {
      setIsSendingWhatsApp(false);
    }
  };

  // Filtered checkins in admin grid
  const filteredCheckins = activeRosterCheckins.filter((c) => {
    const matchesSearch =
      c.id.toLowerCase().includes(adminSearch.toLowerCase()) ||
      c.doctorName.toLowerCase().includes(adminSearch.toLowerCase()) ||
      c.doctorArabicName.includes(adminSearch);
    
    const matchesDept = adminDeptFilter === "All" || c.department === adminDeptFilter;

    let matchesShift = true;
    if (adminShiftFilter !== "All") {
      if (adminShiftFilter === "24h") {
        matchesShift =
          c.shifts.includes("Morning shift") &&
          c.shifts.includes("Evening shift") &&
          c.shifts.includes("Night shift");
      } else {
        matchesShift = c.shifts.includes(adminShiftFilter);
      }
    }
    
    return matchesSearch && matchesDept && matchesShift;
  });

  // Departments list for filter dropdown
  const uniqueDepts = Array.from(new Set(activeRosterCheckins.map((c) => c.department)));

  return (
    <div id="app-root" className="min-h-screen bg-[#F6F7F9] font-sans flex flex-col text-[#111827]">
      
      {/* Flat Brand App Bar */}
      <header className="bg-[#063b30] text-white sticky top-0 z-40">
        <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-2.5 sm:min-h-[60px] flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <EliteLogo className="w-7 h-7 text-white shrink-0" title="Elite Hospital" />
            <div className="min-w-0">
              <p className="text-[13px] text-white/80 font-normal leading-tight">Elite Hospital</p>
              <h1 className="text-[16px] font-semibold text-white leading-tight truncate">Doctors Check-In</h1>
            </div>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4">
            <LiveClock />
            {isAdminAuthenticated ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsCommandPaletteOpen(true)}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/10 hover:bg-white/15 text-white border border-white/20 text-[13px] font-semibold rounded-[6px] cursor-pointer"
                  title="Open Quick Command Palette (Cmd+K / Ctrl+K)"
                >
                  <Command className="w-3.5 h-3.5" />
                  <span>Quick Jump</span>
                </button>
                <button
                  id="admin-logout-btn"
                  onClick={() => {
                    setIsAdminAuthenticated(false);
                    setIsAdminMode(false);
                    setAdminRole(null);
                    setAdminPasscode("");
                    setAdminTab("roster");
                  }}
                  className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white border border-white/25 text-[13px] font-semibold rounded-[6px] cursor-pointer whitespace-nowrap"
                  title={adminRole === "coordinator" ? "Logout Coordinator" : "Logout Admin"}
                >
                  {adminRole === "coordinator" ? "Logout" : "Logout"}
                </button>
              </div>
            ) : (
              <button
                id="admin-login-trigger"
                onClick={() => setShowAdminLogin(true)}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white border border-white/25 text-[13px] font-semibold rounded-[6px] cursor-pointer whitespace-nowrap"
              >
                Admin
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 flex flex-col justify-center">
        
        {/* Toggle between Patient Check-in and Admin/Coordinator Dashboard if Authenticated */}
        {isAdminAuthenticated && (
          <div className="mb-5 flex justify-center">
            <div className="bg-white p-1 rounded-[6px] inline-flex items-center gap-1 border border-[#E3E6EA] max-w-full overflow-x-auto">
              <button
                onClick={() => setIsAdminMode(false)}
                className={`px-3.5 py-1.5 rounded-[4px] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  !isAdminMode
                    ? "bg-[#063b30] text-white"
                    : "text-[#4B5563] hover:text-[#111827] hover:bg-[#F6F7F9]"
                }`}
              >
                <Stethoscope className="w-4 h-4 shrink-0" />
                <span>Physician check-in</span>
              </button>
              <button
                onClick={() => {
                  setIsAdminMode(true);
                  if (adminRole === "coordinator") {
                    setAdminTab("database");
                    fetchFullDoctorsDatabase(true);
                  }
                }}
                className={`px-3.5 py-1.5 rounded-[4px] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  isAdminMode
                    ? "bg-[#063b30] text-white"
                    : "text-[#4B5563] hover:text-[#111827] hover:bg-[#F6F7F9]"
                }`}
              >
                {adminRole === "coordinator" ? (
                  <>
                    <Database className="w-4 h-4 shrink-0" />
                    <span>Physician database ({fullDoctorList.length})</span>
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4 shrink-0" />
                    <span>Control panel ({checkins.length})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <AnimatePresence mode="wait">
          {!isAdminMode ? (
            checkinEntryMode === "select" ? (
              <EntryModeSelector
                activeSheetDate={activeTodaySheetDate || getActiveHospitalSheetDateStr()}
                todayCheckinsCount={checkins.length}
                isLoadingCount={!hasLoadedCheckins}
                onSelectMode={(mode) => setCheckinEntryMode(mode)}
              />
            ) : checkinEntryMode === "weekly" ? (
              <WeeklyRosterPlanner
                activeSheetDate={activeTodaySheetDate || getActiveHospitalSheetDateStr()}
                onBackToModes={() => setCheckinEntryMode("select")}
                onSwitchToDaily={() => setCheckinEntryMode("daily")}
                onSaved={() => {
                  fetchCheckins();
                  fetchRosterDates();
                }}
              />
            ) : (
            /* ======================================================= */
            /*                 PHYSICIAN CHECK-IN VIEW                 */
            /* ======================================================= */
            <motion.div
              key="checkin-screen"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="max-w-2xl mx-auto w-full"
            >
              <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-5 sm:p-6">
                
                <div className="pb-4 mb-5 border-b border-[#E3E6EA]">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <button
                      id="daily-back-to-modes-btn"
                      type="button"
                      onClick={() => setCheckinEntryMode("select")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] text-[13px] font-semibold cursor-pointer"
                      title="Back to Entry Mode Selector"
                      aria-label="Back to Entry Mode Selector"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      <span>Back</span>
                    </button>
                    <button
                      id="daily-switch-to-weekly-btn"
                      type="button"
                      onClick={() => setCheckinEntryMode("weekly")}
                      className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#111827] bg-white hover:bg-[#F6F7F9] border border-[#E3E6EA] px-3 py-1.5 rounded-[6px] cursor-pointer whitespace-nowrap"
                    >
                      <CalendarDays className="w-4 h-4 text-[#4B5563]" />
                      <span>Weekly Doctors</span>
                    </button>
                  </div>
                  <h2
                    className="text-xl font-semibold text-[#111827] w-full"
                    style={{ textWrap: "balance" }}
                  >
                    Daily Doctor Check-In
                  </h2>
                </div>

                <div className="space-y-5">

                  {/* STEP 1: Enter ID / Code */}
                  <div className="space-y-2" ref={searchBoxRef}>
                    <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                      <label htmlFor="physician-id-input" className="text-[14px] font-semibold text-[#111827] block cursor-pointer">
                        Employee ID or name
                      </label>
                      <span className="text-[#4B5563] font-normal text-[13px] arabic-font sm:text-right" dir="rtl" lang="ar">
                        البحث بالإسم او الكود
                      </span>
                    </div>

                    <form onSubmit={handleSearchDoctor} className="flex gap-2">
                      <div className="relative flex-1 min-w-0">
                        <input
                           ref={physicianInputRef}
                           id="physician-id-input"
                           type="text"
                           value={inputId}
                           aria-invalid={!!searchFieldError}
                           aria-describedby={searchFieldError ? "physician-id-error" : undefined}
                           onChange={(e) => {
                             const nextVal = e.target.value;
                             setInputId(nextVal);
                             setSearchFieldError("");
                             setErrorMessage("");
                             setSearched(false);
                             setFoundDoctor(null);
                             setIsManualReg(false);
                             setSelectedShifts([]);
                             setSubmitSuccess(null);
                             setActiveSuggestionIdx(0);
                           }}
                           onFocus={() => {
                             if (suggestions.length > 0) setShowSuggestions(true);
                           }}
                           onKeyDown={(e) => {
                             if (!showSuggestions || suggestions.length === 0) return;
                             if (e.key === "ArrowDown") {
                               e.preventDefault();
                               setActiveSuggestionIdx((prev) => (prev + 1) % suggestions.length);
                             } else if (e.key === "ArrowUp") {
                               e.preventDefault();
                               setActiveSuggestionIdx((prev) => (prev - 1 + suggestions.length) % suggestions.length);
                             } else if (e.key === "Enter" && suggestions[activeSuggestionIdx]) {
                               e.preventDefault();
                               const doc = suggestions[activeSuggestionIdx];
                               setInputId(doc.id);
                               setSearchFieldError("");
                               setFoundDoctor(doc);
                               setIsManualReg(false);
                               setSearched(true);
                               setSuggestions([]);
                               setShowSuggestions(false);
                             }
                           }}
                           disabled={submitting || !!submitSuccess}
                           className={`w-full h-11 pl-3.5 pr-16 bg-white border rounded-[6px] text-[15px] font-sans font-normal text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none ${
                             searchFieldError ? "border-rose-600" : "border-[#E3E6EA]"
                           }`}
                        />
                        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
                          {inputId && !submitting && !submitSuccess && (
                            <button
                              type="button"
                              onClick={handleResetForm}
                              className="p-1 text-[#6B7280] hover:text-[#111827] rounded-[4px] cursor-pointer"
                              aria-label="Clear search input"
                              title="Clear"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                          <Search className="w-4 h-4 text-[#6B7280] pointer-events-none" />
                        </div>

                        {/* Search Autocomplete Suggestions Dropdown */}
                        {showSuggestions && suggestions.length > 0 && (
                          <div className="absolute left-0 right-0 mt-1.5 bg-white border border-[#E3E6EA] rounded-[6px] shadow-md z-50 max-h-64 overflow-y-auto divide-y divide-[#E3E6EA]">
                            {suggestions.map((doc, idx) => {
                              const isHighlighted = idx === activeSuggestionIdx;
                              return (
                                <button
                                  key={`sug-${doc.id}-${idx}`}
                                  type="button"
                                  onMouseEnter={() => setActiveSuggestionIdx(idx)}
                                  onClick={() => {
                                    setInputId(doc.id);
                                    setSearchFieldError("");
                                    setFoundDoctor(doc);
                                    setIsManualReg(false);
                                    setSearched(true);
                                    setSuggestions([]);
                                    setShowSuggestions(false);
                                  }}
                                  className={`w-full text-left px-3.5 py-2.5 flex justify-between items-center gap-3 text-[14px] cursor-pointer ${
                                    isHighlighted ? "bg-[#F6F7F9]" : "hover:bg-[#F6F7F9]"
                                  }`}
                                >
                                  <div className="text-[#111827] font-semibold min-w-0">
                                    <div className="truncate">{doc.name}</div>
                                    <div className="text-[13px] text-[#4B5563] font-normal arabic-font mt-0.5" dir="rtl" lang="ar">{doc.arabicName}</div>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <span className="text-[13px] font-normal bg-[#F6F7F9] text-[#111827] px-2 py-0.5 rounded-[4px] border border-[#E3E6EA]">
                                      {doc.department}
                                    </span>
                                    <div className="text-[13px] text-[#4B5563] font-mono tabular-nums mt-1">ID: {doc.id}</div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      
                      <button
                        id="search-doctor-btn"
                        type="submit"
                        disabled={submitting || !!submitSuccess}
                        className="h-11 px-4 sm:px-5 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold rounded-[6px] flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed text-[14px] cursor-pointer whitespace-nowrap shrink-0"
                      >
                        Find Profile
                      </button>
                    </form>

                    {searchFieldError && (
                      <p id="physician-id-error" role="alert" className="text-[13px] text-rose-700 font-normal">
                        {searchFieldError}
                      </p>
                    )}
                  </div>

                  {/* STEP 2: Doctor Profile details (predefined found, or manual entry) */}
                  <AnimatePresence mode="wait">
                    {searched && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                        className="overflow-hidden"
                      >
                        {foundDoctor ? (() => {
                          const existingTodayCheckin = checkins.find(
                            (c) => c.id.trim().toLowerCase() === foundDoctor.id.trim().toLowerCase()
                          );
                          return (
                            /* Predefined Profile Found Visual Card */
                            <div className="p-4 bg-[#F6F7F9] rounded-[6px] border border-[#E3E6EA] grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] items-start gap-3 sm:gap-4">
                              <div className="min-w-0 max-w-md space-y-1">
                                <h3 className="text-[17px] font-semibold text-[#111827] leading-snug line-clamp-2">
                                  {foundDoctor.name}
                                </h3>
                                <p className="text-[15px] text-[#374151] font-normal arabic-font" dir="rtl" lang="ar">
                                  {foundDoctor.arabicName}
                                </p>
                                {existingTodayCheckin && (
                                  <p className="inline-flex items-center gap-1.5 pt-1 text-[13px] font-normal text-[#111827]">
                                    <CheckCircle className="w-4 h-4 text-[#063b30] shrink-0" />
                                    <span>Checked in today ({formatShiftsForDisplay(existingTodayCheckin.shifts)})</span>
                                  </p>
                                )}
                              </div>
                              <div className="shrink-0 sm:text-right">
                                <span className="inline-block px-2.5 py-1 bg-white text-[#111827] border border-[#E3E6EA] text-[13px] font-semibold rounded-[6px]">
                                  {foundDoctor.department}
                                </span>
                                <p className="text-[13px] text-[#4B5563] mt-1.5 font-mono font-normal tabular-nums">
                                  ID: {foundDoctor.id}
                                </p>
                              </div>
                            </div>
                          );
                        })() : isManualReg ? (
                          /* Manual Entry Form */
                          <div className="p-4 bg-[#F6F7F9] rounded-[6px] border border-[#E3E6EA] space-y-4">
                            <div className="flex items-start gap-2 text-[#111827] text-[14px]">
                              <AlertCircle className="w-4 h-4 text-[#4B5563] shrink-0 mt-0.5" />
                              <div>
                                <span className="font-semibold">Doctor not found in registry.</span>
                                <p className="text-[#4B5563] font-normal text-[13px] mt-0.5">Enter physician details below to check in.</p>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label htmlFor="manual-doctor-name" className="text-[13px] font-semibold text-[#111827] block">English name</label>
                                <input
                                  id="manual-doctor-name"
                                  type="text"
                                  placeholder="Dr. First Last"
                                  value={manualName}
                                  onChange={(e) => setManualName(e.target.value)}
                                  className="w-full px-3 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                                />
                              </div>
                              <div className="space-y-1">
                                <label htmlFor="manual-doctor-arabic-name" className="text-[13px] font-semibold text-[#111827] block sm:text-right" dir="rtl" lang="ar">اسم الطبيب (بالعربية)</label>
                                <input
                                  id="manual-doctor-arabic-name"
                                  type="text"
                                  dir="rtl"
                                  lang="ar"
                                  placeholder="د. الاسم الكامل"
                                  value={manualArabicName}
                                  onChange={(e) => setManualArabicName(e.target.value)}
                                  className="w-full px-3 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none text-right font-sans"
                                />
                              </div>
                            </div>

                            <div className="space-y-1">
                              <label htmlFor="manual-doctor-dept" className="text-[13px] font-semibold text-[#111827] block">Department / specialty</label>
                              <select
                                id="manual-doctor-dept"
                                value={manualDept}
                                onChange={(e) => setManualDept(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                              >
                                <option value="">-- Choose Specialization / Department --</option>
                                {COMMON_DEPARTMENTS.map((dept, idx) => (
                                  <option key={`mdept-${dept}-${idx}`} value={dept}>{dept}</option>
                                ))}
                                <option value="Other Clinic">Other Clinic</option>
                              </select>
                            </div>
                          </div>
                        ) : null}
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* STEP 3: Shift Selection */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap justify-between items-center gap-2">
                      <span className="text-[14px] font-semibold text-[#111827]">
                        Shifts
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleToggle24HourDuty}
                          disabled={submitting || !!submitSuccess}
                          className={`px-2.5 py-1 rounded-[6px] text-[13px] font-semibold border cursor-pointer flex items-center gap-1.5 disabled:opacity-50 ${
                            selectedShifts.length === 3
                              ? "bg-[#063b30] text-white border-[#063b30]"
                              : "bg-white text-[#111827] border-[#E3E6EA] hover:bg-[#F6F7F9]"
                          }`}
                          title="Toggle all 3 shifts (24-Hour Full Duty)"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>24h Full Duty</span>
                        </button>
                        <span className="text-[13px] text-[#4B5563] font-mono tabular-nums">
                          {selectedShifts.length} / 3 selected
                        </span>
                      </div>
                    </div>

                    <div className="border border-[#E3E6EA] rounded-[6px] divide-y divide-[#E3E6EA] bg-white overflow-hidden">
                      {(() => {
                        const recommendedShiftId = getRecommendedCairoShift();
                        return SHIFT_OPTIONS.map((shift, idx) => {
                          const isSelected = selectedShifts.includes(shift.id);
                          const isRecommended = shift.id === recommendedShiftId;
                          
                          return (
                            <button
                              id={`shift-card-${shift.id.replace(/\s+/g, "-")}`}
                              key={`shift-${shift.id}-${idx}`}
                              type="button"
                              role="checkbox"
                              aria-checked={isSelected}
                              disabled={submitting || !!submitSuccess}
                              onClick={() => handleToggleShift(shift.id)}
                              className={`w-full flex items-center justify-between gap-3 px-4 py-3 text-left cursor-pointer disabled:opacity-60 transition-colors ${
                                isSelected ? "bg-[#F6F7F9]" : "bg-white hover:bg-[#F6F7F9]/60"
                              }`}
                            >
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                <span
                                  aria-hidden="true"
                                  className={`mt-0.5 w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${
                                    isSelected
                                      ? "border-[#063b30] bg-[#063b30] text-white"
                                      : "border-[#9CA3AF] bg-white"
                                  }`}
                                >
                                  {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="text-[14px] font-semibold text-[#111827]">
                                      {shift.labelEn}
                                    </span>
                                    {isRecommended && (
                                      <span className="text-[13px] font-semibold text-[#063b30]">
                                        Active now
                                      </span>
                                    )}
                                  </div>
                                  <span className="block text-[13px] text-[#4B5563] font-normal mt-0.5">
                                    {shift.descriptionEn}
                                  </span>
                                </div>
                              </div>
                              <span
                                className="text-[13px] font-normal text-[#4B5563] arabic-font shrink-0 text-right"
                                dir="rtl"
                                lang="ar"
                              >
                                {shift.labelAr}
                              </span>
                            </button>
                          );
                        });
                      })()}
                    </div>
                  </div>

                  {/* Errors / Warnings */}
                  {errorMessage && (
                    <div role="alert" aria-live="assertive" className="bg-rose-50 text-rose-900 px-3.5 py-2.5 rounded-[6px] border border-rose-200 flex items-start gap-2 text-[13px] font-normal">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-700 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  {/* Submission success screen layout */}
                  <AnimatePresence>
                    {submitSuccess && (
                      <motion.div
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                        className="bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] rounded-[6px] p-5 flex flex-col items-center text-center space-y-3 relative overflow-hidden"
                      >
                        <CheckCircle className="w-6 h-6 text-[#063b30]" />
                        <div>
                          <span className="text-[13px] font-semibold text-[#063b30] block">Attendance saved</span>
                          <h4 className="text-[18px] font-semibold text-[#111827] mt-0.5">Thank you, Dr. {submitSuccess.doctorName}</h4>
                          <p className="text-[#4B5563] font-normal text-[14px] arabic-font mt-0.5" dir="rtl" lang="ar">تم تسجيل حضوركم بنجاح: د. {submitSuccess.doctorArabicName}</p>
                          <div className="mt-2.5 inline-flex gap-1.5 flex-wrap justify-center">
                            {(() => {
                              let displayShifts = [...submitSuccess.shifts];
                              if (displayShifts.length === 3 &&
                                  displayShifts.includes("Morning shift") &&
                                  displayShifts.includes("Evening shift") &&
                                  displayShifts.includes("Night shift")) {
                                displayShifts = ["24 shift"];
                              }
                              return displayShifts.map((sh, idx) => (
                                <span key={`sh-${sh}-${idx}`} className="bg-white text-[#111827] border border-[#E3E6EA] px-2.5 py-0.5 rounded-[6px] text-[13px] font-mono">
                                  {SHIFT_MAP_AR[sh] || sh}
                                </span>
                              ));
                            })()}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={handleResetForm}
                            className="px-4 py-2 bg-[#063b30] hover:bg-[#042d24] text-white text-[13px] font-semibold rounded-[6px] cursor-pointer"
                          >
                            Check In Another Doctor
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (submitResetTimerRef.current) {
                                clearTimeout(submitResetTimerRef.current);
                                submitResetTimerRef.current = null;
                              }
                              setSubmitSuccess(null);
                            }}
                            className="px-4 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] text-[13px] font-semibold rounded-[6px] cursor-pointer"
                          >
                            Edit My Shifts
                          </button>
                        </div>

                        {/* Smooth 5s Auto-Reset Progress Indicator */}
                        <motion.div
                          initial={{ scaleX: 1 }}
                          animate={{ scaleX: 0 }}
                          transition={{ duration: 5, ease: "linear" }}
                          style={{ transformOrigin: "left" }}
                          className="absolute bottom-0 inset-x-0 h-1 bg-[#063b30]/40"
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Bottom Action buttons */}
                  <div className="flex gap-3 pt-4 border-t border-[#E3E6EA]">
                    <button
                      id="reset-form-btn"
                      type="button"
                      onClick={handleResetForm}
                      disabled={submitting || !inputId}
                      className="px-4 h-11 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold rounded-[6px] text-[14px] border border-[#E3E6EA] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      Reset
                    </button>
                    
                    <button
                      id="submit-checkin-btn"
                      type="button"
                      disabled={!inputId.trim() || selectedShifts.length === 0 || submitting || !!submitSuccess}
                      onClick={handleSubmitCheckin}
                      className="flex-1 h-11 bg-[#063b30] hover:bg-[#042d24] text-white rounded-[6px] font-semibold text-[14px] sm:text-[15px] flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                    >
                      {submitting ? (
                        <>
                          <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                          <span>Confirming...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle className="w-4 h-4 shrink-0" />
                          <span>Confirm attendance</span>
                        </>
                      )}
                    </button>
                  </div>

                </div>
              </div>
            </motion.div>
            )
          ) : (
            
            /* ======================================================= */
            /*                 CONTROL PANEL DASHBOARD                 */
            /* ======================================================= */
            <motion.div
              key="admin-dashboard"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.25 }}
              className="space-y-6"
            >
              
              {/* Admin Navigation Sub-Tabs */}
              <div className="border-b border-[#E3E6EA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-5 overflow-x-auto -mb-px min-w-0">
                  {adminRole === "admin" && (
                    <button
                      type="button"
                      onClick={() => setAdminTab("roster")}
                      className={`whitespace-nowrap pb-2.5 pt-1 text-[14px] font-semibold border-b-2 transition-colors cursor-pointer shrink-0 ${
                        adminTab === "roster"
                          ? "border-[#063b30] text-[#111827]"
                          : "border-transparent text-[#6B7280] hover:text-[#111827]"
                      }`}
                    >
                      Live roster
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAdminTab("database");
                      fetchFullDoctorsDatabase(true);
                    }}
                    className={`whitespace-nowrap pb-2.5 pt-1 text-[14px] font-semibold border-b-2 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                      adminTab === "database"
                        ? "border-[#063b30] text-[#111827]"
                        : "border-transparent text-[#6B7280] hover:text-[#111827]"
                    }`}
                  >
                    <span>Physician database ({fullDoctorList.length})</span>
                    {adminRole === "coordinator" && (
                      <span className="text-[13px] font-normal text-[#4B5563]">
                        · Coordinator
                      </span>
                    )}
                  </button>

                  {adminRole === "admin" && (
                    <button
                      type="button"
                      onClick={() => {
                        setAdminTab("duplicates");
                        fetchFullDoctorsDatabase(true);
                      }}
                      className={`whitespace-nowrap pb-2.5 pt-1 text-[14px] font-semibold border-b-2 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                        adminTab === "duplicates"
                          ? "border-[#063b30] text-[#111827]"
                          : "border-transparent text-[#6B7280] hover:text-[#111827]"
                      }`}
                    >
                      <span>Duplicated IDs</span>
                      {duplicateGroups.length > 0 && (
                        <span className="text-[13px] font-mono tabular-nums text-rose-700">
                          ({duplicateGroups.length})
                        </span>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAdminTab("calls");
                      fetchDoctorCalls();
                    }}
                    className={`whitespace-nowrap pb-2.5 pt-1 text-[14px] font-semibold border-b-2 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                      adminTab === "calls"
                        ? "border-[#063b30] text-[#111827]"
                        : "border-transparent text-[#6B7280] hover:text-[#111827]"
                    }`}
                  >
                    <span>Doctor calls</span>
                    {doctorCalls.length > 0 && (
                      <span className="text-[13px] font-mono tabular-nums text-[#4B5563]">
                        ({doctorCalls.length})
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setAdminTab("prayer");
                      fetchPrayerStatus();
                    }}
                    className={`whitespace-nowrap pb-2.5 pt-1 text-[14px] font-semibold border-b-2 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                      adminTab === "prayer"
                        ? "border-[#063b30] text-[#111827]"
                        : "border-transparent text-[#6B7280] hover:text-[#111827]"
                    }`}
                  >
                    <span>Prayer times</span>
                    <span className="text-[13px] font-normal text-[#4B5563]">
                      {prayerStatus?.isPaused ? "· Paused" : "· Live"}
                    </span>
                  </button>
                </div>

                {adminTab === "database" && (
                  <div className="flex items-center gap-2 pb-2 sm:pb-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleOpenAddDoctor}
                      className="px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] rounded-[6px] transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>Add physician</span>
                    </button>

                    <button
                      type="button"
                      onClick={downloadPhysiciansDatabaseXLS}
                      disabled={isDownloadingDatabase}
                      className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold text-[13px] rounded-[6px] transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {isDownloadingDatabase ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FileSpreadsheet className="w-4 h-4 text-[#4B5563]" />
                      )}
                      <span>{isDownloadingDatabase ? "Downloading..." : "Download XLS"}</span>
                    </button>
                  </div>
                )}
              </div>

              {adminTab === "database" ? (
                /* ======================================================= */
                /*           PHYSICIAN DATABASE MANAGEMENT TAB             */
                /* ======================================================= */
                <div className="space-y-5">
                  {/* Search, Specialty Filter & Add Physician Header */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
                      <div className="flex flex-col sm:flex-row gap-2.5 flex-1 min-w-0">
                        <div className="relative flex-1 min-w-0">
                          <input
                            type="text"
                            placeholder="Search by ID, name, or phone..."
                            value={dbSearch}
                            onChange={(e) => setDbSearch(e.target.value)}
                            className="w-full pl-9 pr-4 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                          />
                          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        <select
                          value={dbDeptFilter}
                          onChange={(e) => setDbDeptFilter(e.target.value)}
                          className="w-full sm:w-auto max-w-full bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-3 py-2 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                        >
                          <option value="All">All specialities ({fullDoctorList.length})</option>
                          {Array.from(new Set(fullDoctorList.map(d => d.department))).sort().map((dept, idx) => (
                            <option key={`dbdept-${dept}-${idx}`} value={dept}>{dept}</option>
                          ))}
                        </select>

                        <select
                          aria-label="Filter by phone coverage"
                          value={dbPhoneFilter}
                          onChange={(e) => setDbPhoneFilter(e.target.value as "all" | "has_phone" | "missing_phone")}
                          className="w-full sm:w-auto max-w-full bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-3 py-2 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                        >
                          <option value="all">All phones</option>
                          <option value="has_phone">Has phone</option>
                          <option value="missing_phone">Missing phone</option>
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 shrink-0">
                        <button
                          onClick={handleOpenAddDoctor}
                          className="px-4 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <UserPlus className="w-4 h-4" />
                          <span>Add physician</span>
                        </button>

                        <span className="text-[13px] font-normal text-[#4B5563] font-mono tabular-nums">
                          {filteredDbDoctors.length} of {fullDoctorList.length} physicians
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Batch Selection Action Bar */}
                  {selectedDbDoctorIds.length > 0 && (
                    <div className="bg-rose-50 border border-rose-200 p-4 rounded-[6px] flex flex-col sm:flex-row items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-rose-900 font-semibold text-[14px]">
                        <span>{selectedDbDoctorIds.length} selected</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <button
                          onClick={handleOpenBatchDeleteModal}
                          disabled={isDeletingDoctor}
                          className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                          <span>Delete selected ({selectedDbDoctorIds.length})</span>
                        </button>
                        <button
                          onClick={() => setSelectedDbDoctorIds([])}
                          className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] cursor-pointer"
                        >
                          Deselect all
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Database Error Banner */}
                  {databaseError && (
                    <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3.5 rounded-[6px] flex items-center justify-between text-[13px] font-normal">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>{databaseError}</span>
                      </div>
                      <button
                        onClick={() => fetchFullDoctorsDatabase(true)}
                        className="px-3 py-1 bg-white border border-rose-300 rounded-[6px] font-semibold hover:bg-rose-100 cursor-pointer text-[13px]"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  {/* Database Physicians Table */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden">
                    <div className="overflow-x-auto max-h-[70vh] overflow-y-auto">
                      <table className="w-full text-left border-collapse">
                        <thead className="sticky top-0 z-10">
                          <tr className="bg-[#F6F7F9] text-[#111827] border-b border-[#E3E6EA] text-[13px] font-semibold">
                            <th className="py-3 px-4 w-10 text-center">
                              <input
                                type="checkbox"
                                checked={
                                  filteredDbDoctors.length > 0 &&
                                  filteredDbDoctors.every((d) => selectedDbDoctorIds.includes(d.id))
                                }
                                onChange={handleSelectAllFilteredDoctors}
                                className="w-4 h-4 accent-[#063b30] rounded cursor-pointer"
                                title="Select / Deselect all visible doctors"
                                aria-label="Select or deselect all visible physicians"
                              />
                            </th>
                            <th className="py-3 px-4">Emp ID</th>
                            <th className="py-3 px-4">English name</th>
                            <th className="py-3 px-4 text-right">Arabic name</th>
                            <th className="py-3 px-4">Specialty</th>
                            <th className="py-3 px-4">Phone</th>
                            <th className="py-3 px-4 text-center">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3E6EA] text-[13px] text-[#111827]">
                          {loadingDatabase && fullDoctorList.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="p-0">
                                <TableSkeleton rows={8} cols={7} />
                              </td>
                            </tr>
                          ) : filteredDbDoctors.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-6">
                                <EmptyState
                                  icon={Search}
                                  title={dbSearch || dbDeptFilter !== "All" ? "No matching physicians" : "No physicians registered"}
                                  description={
                                    dbSearch || dbDeptFilter !== "All"
                                      ? "No physicians matched your search query or department filter."
                                      : "No physicians currently exist in the database."
                                  }
                                  actionLabel={dbSearch || dbDeptFilter !== "All" ? "Clear filters" : "Add physician"}
                                  onAction={
                                    dbSearch || dbDeptFilter !== "All"
                                      ? () => { setDbSearch(""); setDbDeptFilter("All"); }
                                      : handleOpenAddDoctor
                                  }
                                />
                              </td>
                            </tr>
                          ) : (
                            filteredDbDoctors.map((doc, idx) => {
                              const isSelected = selectedDbDoctorIds.includes(doc.id);
                              return (
                                <tr
                                  key={`dbdoc-${doc.id}-${idx}`}
                                  className={`transition-colors ${
                                    isSelected ? "bg-amber-50/70" : "hover:bg-[#F6F7F9]/60"
                                  }`}
                                >
                                  <td className="py-3 px-4 text-center">
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => handleToggleSelectDoctor(doc.id)}
                                      className="w-4 h-4 accent-[#063b30] rounded cursor-pointer"
                                      aria-label={`Select Dr. ${doc.name}`}
                                    />
                                  </td>
                                  <td className="py-3 px-4 font-mono font-normal text-[#111827] tabular-nums">
                                    <button
                                      type="button"
                                      onClick={() => copyToClipboard(doc.id, `ID ${doc.id}`)}
                                      className="bg-[#F6F7F9] hover:bg-slate-200/70 border border-[#E3E6EA] px-2 py-0.5 rounded-[4px] inline-flex items-center gap-1 cursor-pointer"
                                      title="Click to copy Employee ID"
                                    >
                                      <span>{doc.id}</span>
                                      <Copy className="w-3 h-3 text-[#6B7280]" />
                                    </button>
                                  </td>
                                  <td className="py-3 px-4 font-semibold text-[#111827]">{doc.name}</td>
                                  <td className="py-3 px-4 text-right font-normal arabic-font text-[#4B5563]" dir="rtl" lang="ar">{doc.arabicName}</td>
                                  <td className="py-3 px-4 font-normal text-[#111827]">
                                    <span className="bg-[#F6F7F9] text-[#111827] px-2 py-0.5 rounded-[4px] text-[13px] border border-[#E3E6EA]">
                                      {doc.department}
                                    </span>
                                  </td>
                                  <td className="py-3 px-4 font-mono tabular-nums">
                                    {doc.mobileNumber ? (
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => copyToClipboard(doc.mobileNumber || "", `Phone ${doc.mobileNumber}`)}
                                          className="text-[#111827] font-normal bg-[#F6F7F9] hover:bg-slate-200/70 px-2 py-0.5 rounded-[4px] border border-[#E3E6EA] flex items-center gap-1 w-fit cursor-pointer"
                                          title="Click to copy phone number"
                                        >
                                          <Phone className="w-3 h-3 text-[#4B5563]" />
                                          <span>{doc.mobileNumber}</span>
                                        </button>
                                        <button
                                          onClick={() => handleOpenEditDoctor(doc)}
                                          className="p-1.5 text-[#4B5563] hover:text-[#111827] hover:bg-[#F6F7F9] rounded-[4px] cursor-pointer"
                                          title="Edit phone number"
                                          aria-label={`Edit phone number for Dr. ${doc.name}`}
                                        >
                                          <Edit className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        onClick={() => handleOpenEditDoctor(doc)}
                                        className="text-[13px] font-semibold text-[#111827] hover:bg-[#F6F7F9] bg-white px-2.5 py-1 rounded-[4px] border border-[#E3E6EA] flex items-center gap-1 cursor-pointer"
                                        title="Add phone number for this physician"
                                        aria-label={`Add phone number for Dr. ${doc.name}`}
                                      >
                                        <Phone className="w-3 h-3 text-[#4B5563]" />
                                        <span>Add phone</span>
                                      </button>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 text-center">
                                    <div className="flex items-center justify-center gap-1.5">
                                      <button
                                        onClick={() => handleOpenEditDoctor(doc)}
                                        className="px-2.5 py-1 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold rounded-[4px] text-[13px] border border-[#E3E6EA] flex items-center gap-1 cursor-pointer"
                                        title="Edit physician details"
                                        aria-label={`Edit physician details for Dr. ${doc.name}`}
                                      >
                                        <Edit className="w-3.5 h-3.5 text-[#4B5563]" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        onClick={() => handleOpenSingleDeleteModal(doc)}
                                        className="p-1.5 flex items-center justify-center text-rose-700 hover:bg-rose-50 rounded-[4px] cursor-pointer"
                                        title="Delete physician from database"
                                        aria-label={`Delete physician Dr. ${doc.name} from database`}
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : adminTab === "duplicates" ? (
                /* ======================================================= */
                /*                 DUPLICATED IDS TAB                      */
                /* ======================================================= */
                <div className="space-y-5">
                  {/* Header Banner & Stats */}
                  <div className="bg-white border border-[#E3E6EA] rounded-[8px] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div>
                        <h3 className="text-[16px] font-semibold text-[#111827] flex items-center gap-2 flex-wrap">
                          <span>Duplicated employee IDs</span>
                          <span className="bg-[#F6F7F9] border border-[#E3E6EA] text-[#111827] text-[13px] font-mono px-2 py-0.5 rounded-[4px] font-normal">
                            {duplicateGroups.length} conflict groups
                          </span>
                        </h3>
                        <p className="text-[13px] text-[#4B5563] mt-0.5">
                          Review records sharing identical employee IDs and keep one or re-assign a unique ID.
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => fetchFullDoctorsDatabase(true)}
                          className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] flex items-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw className="w-4 h-4 text-[#4B5563]" />
                          <span>Refresh audit</span>
                        </button>
                      </div>
                    </div>

                    {/* Filter and Search Bar for Duplicates */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-3 border-t border-[#E3E6EA]">
                      <div className="flex flex-col sm:flex-row gap-2.5 flex-1 min-w-0">
                        <div className="relative flex-1 min-w-0">
                          <input
                            type="text"
                            placeholder="Search duplicated IDs or names..."
                            value={dupSearch}
                            onChange={(e) => setDupSearch(e.target.value)}
                            className="w-full pl-9 pr-4 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                          />
                          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        <select
                          value={dupDeptFilter}
                          onChange={(e) => setDupDeptFilter(e.target.value)}
                          className="w-full sm:w-auto max-w-full bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-3 py-2 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                        >
                          <option value="All">All specialities ({duplicateGroups.length} groups)</option>
                          {Array.from(
                            new Set(
                              duplicateGroups.flatMap((g) => g.doctors.map((d) => d.department))
                            )
                          )
                            .sort()
                            .map((dept, idx) => (
                              <option key={`dupdept-${dept}-${idx}`} value={dept}>
                                {dept}
                              </option>
                            ))}
                        </select>
                      </div>

                      <div className="text-[13px] font-normal text-[#4B5563] font-mono tabular-nums shrink-0">
                        {filteredDuplicateGroups.length} of {duplicateGroups.length} groups
                      </div>
                    </div>
                  </div>

                  {/* Batch Operations Bar for Duplicated Items */}
                  {selectedDupItemKeys.length > 0 && (
                    <div className="bg-rose-50 border border-rose-200 p-4 rounded-[6px] flex flex-col sm:flex-row items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-rose-900 font-semibold text-[14px]">
                        <span>{selectedDupItemKeys.length} duplicate record(s) selected</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <button
                          onClick={handleBatchDeleteSelectedDupItems}
                          disabled={isDeletingDoctor}
                          className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 cursor-pointer"
                        >
                          {isDeletingDoctor ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                          <span>Delete selected</span>
                        </button>
                        <button
                          onClick={() => setSelectedDupItemKeys([])}
                          className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] cursor-pointer"
                        >
                          Deselect all
                        </button>
                      </div>
                    </div>
                  )}

                  {/* List of Duplicate Groups */}
                  {loadingDatabase && fullDoctorList.length === 0 ? (
                    <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-6">
                      <TableSkeleton rows={4} cols={5} />
                    </div>
                  ) : filteredDuplicateGroups.length === 0 ? (
                    <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-10 text-center space-y-2.5">
                      <CheckCircle className="w-6 h-6 text-[#063b30] mx-auto" />
                      <h4 className="text-[16px] font-semibold text-[#111827]">No duplicated IDs found</h4>
                      <p className="text-[13px] text-[#4B5563] max-w-md mx-auto">
                        {dupSearch || dupDeptFilter !== "All"
                          ? "No duplicated ID conflict groups match your current filter."
                          : "All physician records in the database have unique employee IDs."}
                      </p>
                      {(dupSearch || dupDeptFilter !== "All") && (
                        <button
                          onClick={() => {
                            setDupSearch("");
                            setDupDeptFilter("All");
                          }}
                          className="mt-2 px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white text-[13px] font-semibold rounded-[6px] cursor-pointer"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {filteredDuplicateGroups.map((group, groupIdx) => {
                        const isGroupAllSelected = group.doctors.every((d) =>
                          selectedDupItemKeys.includes(`${d.id}___${d.name}`)
                        );

                        return (
                          <div
                            key={`dupgroup-${group.normId}-${groupIdx}`}
                            className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden"
                          >
                            {/* Duplicate Group Header */}
                            <div className="bg-[#F6F7F9] border-b border-[#E3E6EA] px-4 py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                              <div className="flex items-center gap-3">
                                <input
                                  type="checkbox"
                                  checked={isGroupAllSelected}
                                  onChange={() => handleSelectAllGroupDupItems(group.doctors)}
                                  className="w-4 h-4 accent-[#063b30] rounded cursor-pointer"
                                  title="Select all records in this conflict group"
                                />
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[13px] font-semibold text-[#111827] font-mono">
                                    ID collision: {group.displayId}
                                  </span>
                                  <span className="text-[13px] font-normal text-[#4B5563]">
                                    ({group.doctors.length} physicians)
                                  </span>
                                </div>
                              </div>

                              <div className="text-[13px] font-normal text-[#4B5563]">
                                Choose Keep this to retain one record.
                              </div>
                            </div>

                            {/* Group Table */}
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="bg-white text-[#4B5563] text-[13px] font-semibold border-b border-[#E3E6EA]">
                                    <th className="py-2.5 px-4 w-10 text-center">Select</th>
                                    <th className="py-2.5 px-4">Emp ID</th>
                                    <th className="py-2.5 px-4">English name</th>
                                    <th className="py-2.5 px-4 text-right">Arabic name</th>
                                    <th className="py-2.5 px-4">Specialty</th>
                                    <th className="py-2.5 px-4">Phone</th>
                                    <th className="py-2.5 px-4 text-center">Actions</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#E3E6EA] text-[13px] text-[#111827]">
                                  {group.doctors.map((doc, docIdx) => {
                                    const itemKey = `${doc.id}___${doc.name}`;
                                    const isItemSelected = selectedDupItemKeys.includes(itemKey);

                                    return (
                                      <tr
                                        key={`dupitem-${group.normId}-${docIdx}`}
                                        className={`transition-colors ${
                                          isItemSelected ? "bg-amber-50/70" : "hover:bg-[#F6F7F9]/60"
                                        }`}
                                      >
                                        <td className="py-3 px-4 text-center">
                                          <input
                                            type="checkbox"
                                            checked={isItemSelected}
                                            onChange={() => handleToggleSelectDupItem(doc)}
                                            className="w-4 h-4 accent-[#063b30] rounded cursor-pointer"
                                          />
                                        </td>
                                        <td className="py-3 px-4 font-mono font-normal text-[#111827]">
                                          <span className="bg-[#F6F7F9] border border-[#E3E6EA] px-2 py-0.5 rounded-[4px]">
                                            {doc.id}
                                          </span>
                                        </td>
                                        <td className="py-3 px-4 font-semibold text-[#111827]">
                                          {doc.name}
                                        </td>
                                        <td className="py-3 px-4 text-right font-normal text-[#4B5563]" dir="rtl" lang="ar">
                                          {doc.arabicName || doc.name}
                                        </td>
                                        <td className="py-3 px-4">
                                          <span className="bg-[#F6F7F9] text-[#111827] px-2 py-0.5 rounded-[4px] text-[13px] font-normal border border-[#E3E6EA]">
                                            {doc.department}
                                          </span>
                                        </td>
                                        <td className="py-3 px-4 font-mono tabular-nums">
                                          {doc.mobileNumber ? (
                                            <span className="text-[#111827] font-normal inline-flex items-center gap-1">
                                              <Phone className="w-3.5 h-3.5 text-[#4B5563]" />
                                              <span>{doc.mobileNumber}</span>
                                            </span>
                                          ) : (
                                            <span className="text-[#6B7280]">No phone</span>
                                          )}
                                        </td>
                                        <td className="py-3 px-4 text-center">
                                          <div className="flex items-center justify-center gap-1.5">
                                            <button
                                              onClick={() => handleKeepOnlyThisDoctor(doc, group.doctors)}
                                              className="px-2.5 py-1 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold rounded-[4px] text-[13px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                              title="Keep this physician record and delete all other conflicting entries in this group"
                                            >
                                              <UserCheck className="w-3.5 h-3.5" />
                                              <span>Keep this</span>
                                            </button>

                                            <button
                                              onClick={() => handleOpenEditDoctor(doc)}
                                              className="px-2.5 py-1 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold rounded-[4px] text-[13px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                              title="Edit physician details or re-assign a unique ID"
                                            >
                                              <Edit className="w-3.5 h-3.5 text-[#4B5563]" />
                                              <span>Re-assign ID</span>
                                            </button>

                                            <button
                                              onClick={() => handleDeleteSingleDupDoctor(doc)}
                                              className="p-1.5 text-rose-700 hover:bg-rose-50 rounded-[4px] cursor-pointer"
                                              title="Delete this single duplicate entry"
                                            >
                                              <Trash2 className="w-4 h-4" />
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : adminTab === "calls" ? (
                /* ======================================================= */
                /*               INPATIENT DOCTOR CALLS TAB                */
                /* ======================================================= */
                <div className="space-y-5">
                  {/* Doctor Calls Header Banner */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-[16px] font-semibold text-[#111827]">Inpatient ward doctor calls</h3>
                          <span className="text-[13px] font-normal text-[#4B5563]">
                            {automationStatus?.isPaused ? "· Paused" : "· Active"}
                          </span>
                        </div>
                        <p className="text-[13px] text-[#4B5563] mt-0.5">
                          Real-time inpatient call dispatcher and WhatsApp mentions
                        </p>
                      </div>

                      {/* Header Actions: Check, Test, Pause, Refresh */}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => {
                            setShowStatusModal(true);
                            fetchAutomationStatus();
                            fetchAuditLogs();
                          }}
                          disabled={isCheckingAutomation}
                          className="px-3 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          title="Check WhatsApp & Green-API connection state"
                        >
                          <Activity className={`w-4 h-4 text-[#4B5563] ${isCheckingAutomation ? "animate-spin" : ""}`} />
                          <span>Check status</span>
                        </button>

                        <button
                          onClick={handlePollQueue}
                          disabled={isPollingQueue}
                          className="px-3 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          title="Immediately poll Green-API for incoming messages"
                        >
                          <RefreshCw className={`w-4 h-4 text-[#4B5563] ${isPollingQueue ? "animate-spin" : ""}`} />
                          <span>Fetch pending</span>
                        </button>

                        <button
                          onClick={() => {
                            const dutyDate = getHospitalDutyDateClient();
                            setCustomCallForm(prev => ({ ...prev, date: dutyDate }));
                            setShowCustomCallModal(true);
                            setCustomCallSuccess(null);
                            fetchCustomCallPreview({ date: dutyDate });
                          }}
                          className="px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          title="Compose and preview a custom inpatient doctor call message"
                        >
                          <Send className="w-4 h-4" />
                          <span>Send custom call</span>
                        </button>

                        <button
                          onClick={handleSendTestMessage}
                          disabled={isSendingTestMessage}
                          className="px-3 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          title="Send a sample test notification to target WhatsApp group"
                        >
                          {isSendingTestMessage ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Sending test...</span>
                            </>
                          ) : (
                            <>
                              <Send className="w-4 h-4 text-[#4B5563]" />
                              <span>Send test</span>
                            </>
                          )}
                        </button>

                        <button
                          onClick={handleTogglePauseAutomation}
                          disabled={isTogglingPause}
                          className={`px-3 py-2 font-semibold text-[13px] rounded-[6px] border flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                            automationStatus?.isPaused
                              ? "bg-[#063b30] hover:bg-[#042d24] text-white border-[#063b30]"
                              : "bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300"
                          }`}
                          title={automationStatus?.isPaused ? "Resume automated dispatching" : "Pause automated dispatching"}
                        >
                          {isTogglingPause ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : automationStatus?.isPaused ? (
                            <Play className="w-4 h-4" />
                          ) : (
                            <Pause className="w-4 h-4" />
                          )}
                          <span>{automationStatus?.isPaused ? "Resume" : "Pause"}</span>
                        </button>

                        <button
                          onClick={fetchDoctorCalls}
                          disabled={loadingDoctorCalls}
                          className="px-3 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] font-semibold text-[13px] rounded-[6px] border border-[#E3E6EA] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw className={`w-4 h-4 text-[#4B5563] ${loadingDoctorCalls ? "animate-spin" : ""}`} />
                          <span>Refresh</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Paused Warning Banner */}
                  {automationStatus?.isPaused && (
                    <div className="bg-amber-50 border border-amber-300 rounded-[6px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-950">
                      <div>
                        <h4 className="font-semibold text-[14px] text-amber-950">WhatsApp automation is paused</h4>
                        <p className="text-[13px] text-amber-900 mt-0.5">
                          Calls are being logged here, but outgoing WhatsApp messages are paused.
                        </p>
                      </div>
                      <button
                        onClick={handleTogglePauseAutomation}
                        disabled={isTogglingPause}
                        className="px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Play className="w-4 h-4" />
                        <span>Resume automation</span>
                      </button>
                    </div>
                  )}

                  {/* Missing Supabase Table Warning Banner */}
                  {automationStatus?.supabaseTableStatus === "missing_table" && (
                    <div className="bg-rose-50 border border-rose-300 rounded-[6px] p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-rose-950">
                      <div>
                        <h4 className="font-semibold text-[14px] text-rose-900">
                          Supabase table &quot;doctor_calls&quot; is missing
                        </h4>
                        <p className="text-[13px] text-rose-800 mt-0.5">
                          Copy the SQL query and run it once in your Supabase SQL Editor.
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(DOCTOR_CALLS_SQL);
                          setCopiedSql(true);
                          setTimeout(() => setCopiedSql(false), 3000);
                        }}
                        className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold text-[13px] rounded-[6px] flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        {copiedSql ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                        <span>{copiedSql ? "SQL copied" : "Copy SQL"}</span>
                      </button>
                    </div>
                  )}

                  {/* WhatsApp Automation Diagnostics Modal */}
                  {showStatusModal && (
                    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
                      <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl p-6 space-y-4">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                          <div className="flex items-center gap-2.5">
                            <div className="p-2 bg-[#e6f2ee] text-[#063b30] rounded-lg">
                              <Activity className="w-5 h-5" />
                            </div>
                            <div>
                              <h3 className="font-bold text-slate-900 text-base">WhatsApp Automation Diagnostics</h3>
                              <p className="text-[11px] text-slate-500">Green-API webhook & connection health check</p>
                            </div>
                          </div>
                          <button
                            onClick={() => setShowStatusModal(false)}
                            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
                          >
                            <X className="w-5 h-5" />
                          </button>
                        </div>

                        <div className="space-y-3 text-xs">
                          {/* Connection state (Listener) */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between">
                            <span className="font-semibold text-slate-600">Listener (Inbound):</span>
                            {automationStatus?.stateInstance === "authorized" ? (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 inline-flex items-center gap-1">
                                <CheckCircle className="w-3 h-3 text-emerald-700" />
                                Authorized & Linked
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-rose-100 text-rose-900 border border-rose-300 inline-flex items-center gap-1">
                                <AlertCircle className="w-3 h-3 text-rose-700" />
                                {automationStatus?.stateInstance || "Not Connected"}
                              </span>
                            )}
                          </div>

                          {/* Connection state (Dedicated Sender) */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between">
                            <span className="font-semibold text-slate-600">Sender (Outbound):</span>
                            {automationStatus?.senderStateInstance === "authorized" ? (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 inline-flex items-center gap-1">
                                <CheckCircle className="w-3 h-3 text-emerald-700" />
                                Authorized & Ready
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-rose-100 text-rose-900 border border-rose-300 inline-flex items-center gap-1">
                                <AlertCircle className="w-3 h-3 text-rose-700" />
                                {automationStatus?.senderStateInstance || "Not Configured"}
                              </span>
                            )}
                          </div>

                          {/* Dispatch Status */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between">
                            <span className="font-semibold text-slate-600">Dispatcher Queue:</span>
                            {automationStatus?.isPaused ? (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                                <Pause className="w-3 h-3 text-amber-700" />
                                Paused by Admin
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 inline-flex items-center gap-1.5">
                                <span className="w-2 h-2 rounded-full bg-emerald-600"></span>
                                Active (Ready for Calls)
                              </span>
                            )}
                          </div>

                          {/* Green-API Webhook Status */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1.5 font-mono text-[11px]">
                            <div className="text-slate-500 font-sans font-bold text-xs flex items-center justify-between">
                              <span>Green-API Webhook Settings:</span>
                              <div className="flex items-center gap-2">
                                <span className={automationStatus?.incomingWebhookEnabled ? "text-emerald-700 font-bold" : "text-amber-700 font-bold"}>
                                  {automationStatus?.incomingWebhookEnabled ? "In: ON" : "In: OFF"}
                                </span>
                                <span className={automationStatus?.outgoingMessageWebhookEnabled ? "text-emerald-700 font-bold" : "text-amber-700 font-bold"}>
                                  {automationStatus?.outgoingMessageWebhookEnabled ? "Out: ON" : "Out: OFF"}
                                </span>
                              </div>
                            </div>
                            <div className="text-slate-700 break-all">
                              <span className="font-semibold text-slate-500">Registered URL:</span>{" "}
                              {automationStatus?.greenApiWebhookUrl || "(Not set in Green-API console)"}
                            </div>
                          </div>

                          {/* Supabase Cloud Table Status */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1.5 text-[11px]">
                            <div className="text-slate-500 font-bold text-xs flex items-center justify-between">
                              <span>Supabase Cloud Database:</span>
                              {automationStatus?.supabaseTableStatus === "ready" ? (
                                <span className="font-bold text-emerald-700 inline-flex items-center gap-1">
                                  <CheckCircle className="w-3 h-3" /> Table Ready (Persisted)
                                </span>
                              ) : automationStatus?.supabaseTableStatus === "missing_table" ? (
                                <span className="font-bold text-rose-700 inline-flex items-center gap-1">
                                  <AlertCircle className="w-3 h-3" /> Table "doctor_calls" Missing
                                </span>
                              ) : (
                                <span className="font-bold text-slate-600">Local Only</span>
                              )}
                            </div>
                            {automationStatus?.supabaseTableStatus === "missing_table" && (
                              <div className="flex items-center justify-between pt-1 border-t border-slate-200">
                                <span className="text-rose-700 font-medium">Create table in Supabase SQL editor:</span>
                                <button
                                  onClick={() => {
                                    navigator.clipboard.writeText(DOCTOR_CALLS_SQL);
                                    setCopiedSql(true);
                                    setTimeout(() => setCopiedSql(false), 3000);
                                  }}
                                  className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] rounded transition-colors cursor-pointer"
                                >
                                  {copiedSql ? "Copied!" : "Copy SQL"}
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Groups Configured */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1.5 font-mono text-[11px]">
                            <div className="text-slate-500 font-sans font-bold text-xs">Group Routing:</div>
                            <div className="text-slate-700">
                              <span className="font-semibold text-slate-500">Monitored Group:</span>{" "}
                              {automationStatus?.sourceGroup || "(Accepts all configured groups)"}
                            </div>
                            <div className="text-slate-700">
                              <span className="font-semibold text-slate-500">Target Doctors Group:</span>{" "}
                              {automationStatus?.targetGroup || "(Not configured in .env)"}
                            </div>
                          </div>

                          {/* Webhook endpoint guidance */}
                          <div className="bg-slate-900 text-slate-200 p-3 rounded-xl font-mono text-[11px] space-y-2">
                            <div className="text-slate-400 font-sans font-bold text-xs flex items-center justify-between">
                              <span>Your App Webhook Endpoint:</span>
                              <button
                                onClick={handleConfigureWebhook}
                                disabled={isConfiguringWebhook}
                                className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-sans font-bold text-[10px] rounded transition-colors disabled:opacity-50 cursor-pointer"
                                title="Automatically register this URL into Green-API instance settings"
                              >
                                {isConfiguringWebhook ? "Configuring..." : "⚡ Auto-Set in Green-API"}
                              </button>
                            </div>
                            <div className="text-emerald-400 select-all break-all">
                              {window.location.origin}/api/whatsapp/webhook
                            </div>
                            <div className="text-slate-400 font-sans text-[10px]">
                              Click "Auto-Set" above or paste into your Green-API console under Webhook settings.
                            </div>
                          </div>

                          {automationStatus?.statusMessage && (
                            <div className="p-3 bg-emerald-50 rounded-xl text-emerald-900 border border-emerald-200 text-xs">
                              {automationStatus.statusMessage}
                            </div>
                          )}

                          {/* Live Webhook & Polling Activity Stream */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2">
                            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                              <div className="flex items-center gap-1.5">
                                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                                <span>Live Ingestion Events ({auditLogs.length})</span>
                              </div>
                              <button
                                onClick={handlePollQueue}
                                disabled={isPollingQueue}
                                className="text-emerald-700 hover:text-emerald-800 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <RefreshCw className={`w-3 h-3 ${isPollingQueue ? "animate-spin" : ""}`} />
                                <span>Poll Now</span>
                              </button>
                            </div>
                            {auditLogs.length === 0 ? (
                              <div className="text-slate-400 italic text-[11px] py-1 bg-white p-2.5 rounded border border-slate-200 text-center">
                                No incoming events recorded yet. Post a call in WhatsApp or click "Poll Now"!
                              </div>
                            ) : (
                              <div className="max-h-36 overflow-y-auto space-y-1.5 font-mono text-[10px] pr-1">
                                {auditLogs.slice(0, 10).map((log) => (
                                  <div key={log.id} className="p-2 bg-white rounded border border-slate-200 space-y-0.5">
                                    <div className="flex items-center justify-between font-bold">
                                      <span className={log.handled ? "text-emerald-700" : "text-amber-700"}>
                                        {log.handled ? `✅ ${log.status}` : "⚠️ Skipped"}
                                      </span>
                                      <span className="text-slate-400 font-normal">{log.displayTime} ({log.source})</span>
                                    </div>
                                    {log.textSnippet && <div className="text-slate-600 truncate font-sans text-[11px]">{log.textSnippet}</div>}
                                    {log.reason && <div className="text-slate-500 font-sans italic text-[10px]">{log.reason}</div>}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                          <button
                            onClick={handleSimulateCall}
                            disabled={isSimulatingCall}
                            className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            title="Simulate receiving an inpatient call through the pipeline"
                          >
                            {isSimulatingCall ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PhoneCall className="w-3.5 h-3.5" />}
                            <span>Simulate Call</span>
                          </button>

                          <div className="flex items-center gap-2">
                            <button
                              onClick={handleSendTestMessage}
                              disabled={isSendingTestMessage}
                              className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              {isSendingTestMessage ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Send className="w-3.5 h-3.5" />
                              )}
                              <span>Send Test Message</span>
                            </button>
                            <button
                              onClick={() => setShowStatusModal(false)}
                              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-lg transition-colors cursor-pointer"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Custom Doctor Call Dispatcher & Live Preview Modal */}
                  {showCustomCallModal && (
                    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
                      <div className="bg-white rounded-2xl max-w-5xl w-full border border-slate-200 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
                        {/* Modal Header */}
                        <div className="px-6 py-4 bg-gradient-to-r from-[#063b30] to-[#0b5446] text-white flex items-center justify-between border-b border-emerald-900">
                          <div className="flex items-center gap-3">
                            <div className="p-2.5 bg-emerald-500/20 text-emerald-300 rounded-xl border border-emerald-500/30">
                              <Send className="w-5 h-5" />
                            </div>
                            <div>
                              <h3 className="font-bold text-base text-white">Dispatch Custom Doctor Call</h3>
                              <p className="text-xs text-emerald-200/80">
                                Page attending physicians via WhatsApp group with live preview & monthly roster matching
                              </p>
                            </div>
                          </div>
                          <button
                            onClick={() => {
                              setShowCustomCallModal(false);
                              setCustomCallSuccess(null);
                            }}
                            className="p-1.5 rounded-lg text-emerald-200 hover:text-white hover:bg-emerald-800/50 transition-colors cursor-pointer"
                          >
                            <X className="w-5 h-5" />
                          </button>
                        </div>

                        {/* Modal Body */}
                        <div className="overflow-y-auto p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
                          {/* Form Parameters (Left Column) */}
                          <div className="lg:col-span-6 space-y-4">
                            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                              <h4 className="font-bold text-xs uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                <Hospital className="w-4 h-4 text-emerald-600" />
                                <span>Call Parameters</span>
                              </h4>
                              <span className="text-[11px] text-slate-400">* Required fields</span>
                            </div>

                            {/* Room / Bed Number */}
                            <div>
                              <label className="block text-xs font-bold text-slate-700 mb-1">
                                Room / Bed Number <span className="text-rose-500">*</span>
                              </label>
                              <input
                                type="text"
                                placeholder="e.g. Room 409 or Bed 302"
                                value={customCallForm.room}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCustomCallForm(prev => ({ ...prev, room: val }));
                                  fetchCustomCallPreview({ room: val });
                                }}
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                              />
                            </div>

                            {/* Specialty / Department Dropdown */}
                            <div>
                              <label className="block text-xs font-bold text-slate-700 mb-1">
                                Medical Specialty / Department <span className="text-rose-500">*</span>
                              </label>
                              <select
                                value={customCallForm.department}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCustomCallForm(prev => ({ ...prev, department: val }));
                                  fetchCustomCallPreview({ department: val });
                                }}
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                              >
                                {SPECIALTY_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.labelAr} - {opt.labelEn}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {/* Date (Roster Date) */}
                            <div>
                              <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center justify-between">
                                <span>Roster Date (Monthly Sheet)</span>
                                <span className="text-[10px] text-emerald-700 font-normal">Exact day matching</span>
                              </label>
                              <input
                                type="date"
                                value={customCallForm.date}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCustomCallForm(prev => ({ ...prev, date: val }));
                                  fetchCustomCallPreview({ date: val });
                                }}
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                              />
                              <p className="text-[10px] text-slate-400 mt-1">
                                Doctors are fetched from the 30-day cumulative monthly sheet for this exact date.
                              </p>
                            </div>

                            {/* Patient Info Grid */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Patient Name
                                </label>
                                <input
                                  type="text"
                                  placeholder="e.g. مصطفى عبد الوهاب"
                                  value={customCallForm.patientName}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCustomCallForm(prev => ({ ...prev, patientName: val }));
                                  }}
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Patient Barcode / MRN
                                </label>
                                <input
                                  type="text"
                                  placeholder="e.g. 0000263656"
                                  value={customCallForm.patientBarcode}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCustomCallForm(prev => ({ ...prev, patientBarcode: val }));
                                  }}
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors font-mono"
                                />
                              </div>
                            </div>

                            {/* Physician & Requester Grid */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Admitting Physician
                                </label>
                                <input
                                  type="text"
                                  placeholder="e.g. Dr. Akram Assem"
                                  value={customCallForm.admittingPhysician}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCustomCallForm(prev => ({ ...prev, admittingPhysician: val }));
                                  }}
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Caller / Nurse Name
                                </label>
                                <input
                                  type="text"
                                  placeholder="e.g. Ward Nurse / Ahmed"
                                  value={customCallForm.callerName}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCustomCallForm(prev => ({ ...prev, callerName: val }));
                                  }}
                                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                                />
                              </div>
                            </div>

                            {/* Clinical Notes / Request Reason */}
                            <div>
                              <label className="block text-xs font-bold text-slate-700 mb-1">
                                Clinical Request / Notes
                              </label>
                              <textarea
                                rows={2}
                                placeholder="e.g. المرور على الحالة بصورة عاجلة ومناظرة نتائج التحاليل"
                                value={customCallForm.notes}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCustomCallForm(prev => ({ ...prev, notes: val }));
                                  fetchCustomCallPreview({ notes: val });
                                }}
                                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:border-emerald-600 focus:outline-hidden transition-colors"
                              />
                            </div>
                          </div>

                          {/* Live Preview Column (Right Column) */}
                          <div className="lg:col-span-6 space-y-4 flex flex-col justify-between">
                            <div className="space-y-4">
                              {/* 1. Matched Attending Doctors from Monthly Sheet */}
                              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2.5">
                                <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                                  <div className="flex items-center gap-1.5">
                                    <Users className="w-4 h-4 text-emerald-600" />
                                    <span>Attending Doctors on Duty ({customCallPreview?.matchingDoctors.length || 0})</span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    {customCallPreview?.isOffShiftCoverage && (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-100 text-amber-800 border border-amber-300 font-semibold">
                                        Off-shift Coverage
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => fetchCustomCallPreview()}
                                      disabled={isLoadingPreview}
                                      className="text-emerald-700 hover:text-emerald-800 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                      title="Refresh doctor matching"
                                    >
                                      <RefreshCw className={`w-3 h-3 ${isLoadingPreview ? "animate-spin" : ""}`} />
                                      <span>Refresh</span>
                                    </button>
                                  </div>
                                </div>

                                {isLoadingPreview ? (
                                  <div className="p-4 bg-white rounded-lg border border-slate-200 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                                    <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                                    <span>Matching doctors from monthly sheet...</span>
                                  </div>
                                ) : !customCallPreview || customCallPreview.matchingDoctors.length === 0 ? (
                                  <div className="p-3 bg-amber-50 rounded-lg border border-amber-200 text-amber-900 text-xs space-y-1">
                                    <div className="font-bold flex items-center gap-1.5 text-amber-800">
                                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                                      <span>No doctor checked in for {customCallPreview?.canonicalDepartment || customCallForm.department}</span>
                                    </div>
                                    <p className="text-[11px] text-amber-700">
                                      No physician checked in on the monthly sheet for this specialty on {customCallForm.date}. You can still dispatch an alert to the group.
                                    </p>
                                  </div>
                                ) : (
                                  <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                                    {customCallPreview.matchingDoctors.map((doc) => {
                                      const isSelected = selectedCustomDoctorIds.length === 0 || selectedCustomDoctorIds.includes(String(doc.id));
                                      return (
                                        <div
                                          key={doc.id}
                                          className={`p-2.5 rounded-lg border transition-all text-xs flex items-center justify-between gap-2 ${
                                            isSelected
                                              ? "bg-white border-emerald-300 shadow-xs"
                                              : "bg-slate-100/70 border-slate-200 opacity-60"
                                          }`}
                                        >
                                          <div className="flex items-center gap-2 min-w-0">
                                            <input
                                              type="checkbox"
                                              checked={isSelected}
                                              onChange={(e) => {
                                                const checked = e.target.checked;
                                                let updated: string[];
                                                if (selectedCustomDoctorIds.length === 0) {
                                                  // currently all selected
                                                  if (!checked) {
                                                    updated = customCallPreview.matchingDoctors
                                                      .filter(d => String(d.id) !== String(doc.id))
                                                      .map(d => String(d.id));
                                                  } else {
                                                    updated = [];
                                                  }
                                                } else {
                                                  if (checked) {
                                                    updated = [...selectedCustomDoctorIds, String(doc.id)];
                                                  } else {
                                                    updated = selectedCustomDoctorIds.filter(id => id !== String(doc.id));
                                                  }
                                                }
                                                setSelectedCustomDoctorIds(updated);
                                                fetchCustomCallPreview(undefined, updated);
                                              }}
                                              className="rounded text-emerald-600 focus:ring-emerald-500 h-3.5 w-3.5 cursor-pointer"
                                            />
                                            <div className="min-w-0">
                                              <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                                                <span>{doc.name}</span>
                                                {doc.arabicName && doc.arabicName !== doc.name && (
                                                  <span className="text-[11px] text-slate-500 font-normal truncate">
                                                    ({doc.arabicName})
                                                  </span>
                                                )}
                                              </div>
                                              <div className="text-[10px] text-slate-500 flex items-center gap-2 mt-0.5">
                                                <span className="inline-flex items-center gap-1"><Phone className="w-2.5 h-2.5" /> {doc.phone || "No phone"}</span>
                                                {doc.waPhone && (
                                                  <span className="text-emerald-700 font-mono font-bold">
                                                    @{doc.waPhone}
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          </div>

                                          <div className="shrink-0 flex flex-col items-end gap-1">
                                            <div className="flex flex-wrap gap-1 justify-end">
                                              {(doc.shifts || []).map((sh: string) => (
                                                <span
                                                  key={sh}
                                                  className="px-1.5 py-0.5 bg-slate-100 text-slate-700 rounded text-[9px] font-semibold"
                                                >
                                                  {sh}
                                                </span>
                                              ))}
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>

                              {/* 2. WhatsApp Message Live Preview Box */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                                  <div className="flex items-center gap-1.5">
                                    <MessageSquare className="w-4 h-4 text-emerald-600" />
                                    <span>WhatsApp Group Message Preview</span>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => copyToClipboard(customCallForm.customMessage || customCallPreview?.formattedMessage || "", "WhatsApp message")}
                                      className="text-slate-600 hover:text-[#063b30] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                      title="Copy preview message"
                                    >
                                      <Copy className="w-3 h-3" />
                                      <span>Copy</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const next = !customCallForm.isEditingMessageText;
                                        setCustomCallForm(prev => ({
                                          ...prev,
                                          isEditingMessageText: next,
                                          customMessage: next ? (prev.customMessage || customCallPreview?.formattedMessage || "") : (customCallPreview?.formattedMessage || "")
                                        }));
                                      }}
                                      className="text-emerald-700 hover:text-emerald-800 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>{customCallForm.isEditingMessageText ? "Reset to Template" : "Customize Message"}</span>
                                    </button>
                                  </div>
                                </div>

                                <div className="bg-slate-900 rounded-xl p-3 border border-slate-700 space-y-2 text-white">
                                  {customCallForm.isEditingMessageText ? (
                                    <textarea
                                      rows={7}
                                      value={customCallForm.customMessage}
                                      onChange={(e) => setCustomCallForm(prev => ({ ...prev, customMessage: e.target.value }))}
                                      className="w-full bg-slate-950 text-emerald-300 font-mono text-xs p-2.5 rounded-lg border border-slate-700 focus:outline-hidden focus:border-emerald-500"
                                      placeholder="Type your custom WhatsApp message here..."
                                    />
                                  ) : (
                                    <pre className="text-emerald-300 font-mono text-[11px] whitespace-pre-wrap select-all max-h-44 overflow-y-auto leading-relaxed">
                                      {customCallForm.customMessage || customCallPreview?.formattedMessage || "Enter a room number to preview the message..."}
                                    </pre>
                                  )}

                                  <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-[10px] text-slate-400">
                                    <span>Target Group: {automationStatus?.targetGroup || "Configured WhatsApp Group"}</span>
                                    <span>Markdown & Mentions Enabled</span>
                                  </div>
                                </div>
                              </div>

                              {/* Success Feedback Banner */}
                              {customCallSuccess && (
                                <div className="p-3 bg-emerald-50 border border-emerald-300 text-emerald-950 rounded-xl text-xs flex items-center justify-between gap-2 shadow-xs">
                                  <div className="flex items-center gap-2">
                                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                                    <span className="font-semibold">{customCallSuccess}</span>
                                  </div>
                                  <button
                                    onClick={() => setCustomCallSuccess(null)}
                                    className="text-emerald-700 hover:text-emerald-900 p-1"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Modal Footer */}
                        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                          <div className="text-xs text-slate-500">
                            {!customCallForm.room.trim() ? (
                              <span className="text-amber-700 font-medium flex items-center gap-1">
                                <AlertCircle className="w-3.5 h-3.5" />
                                Please specify a Room or Bed number
                              </span>
                            ) : (
                              <span className="text-emerald-700 font-medium flex items-center gap-1">
                                <CheckCircle className="w-3.5 h-3.5" />
                                Ready to page physicians for Room {customCallForm.room}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setShowCustomCallModal(false);
                                setCustomCallSuccess(null);
                              }}
                              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-xs rounded-lg transition-colors cursor-pointer"
                            >
                              Close
                            </button>

                            <button
                              type="button"
                              onClick={handleSendCustomCall}
                              disabled={!customCallForm.room.trim() || isSendingCustomCall}
                              className="px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-lg transition-all flex items-center gap-2 shadow-sm hover:shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {isSendingCustomCall ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                  <span>Sending to WhatsApp...</span>
                                </>
                              ) : (
                                <>
                                  <Send className="w-4 h-4 text-emerald-200" />
                                  <span>Confirm & Send Alert</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Action Feedback Toast */}
                  {callActionFeedback && (
                    <div className={`p-3.5 rounded-[6px] border text-[13px] flex items-center justify-between gap-3 ${
                      callActionFeedback.success
                        ? "bg-emerald-50 text-emerald-900 border-emerald-200"
                        : "bg-rose-50 text-rose-900 border-rose-200"
                    }`}>
                      <div className="flex items-center gap-2">
                        {callActionFeedback.success ? (
                          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        )}
                        <span className="font-normal">{callActionFeedback.message}</span>
                      </div>
                      <button
                        onClick={() => setCallActionFeedback(null)}
                        className="text-[#4B5563] hover:text-[#111827] p-1 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {/* Plain Figures Row */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E3E6EA]">
                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">{doctorCalls.length}</div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">Total calls recorded</div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">
                        {doctorCalls.filter(c => c.status === "dispatched").length}
                      </div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">Dispatched to doctor</div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">
                        {doctorCalls.filter(c => c.status === "no_doctor_present").length}
                      </div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">No doctor present</div>
                    </div>
                  </div>

                  {/* Filters & Search Control Bar */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
                      {/* Date Filter */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <label className="text-[13px] font-semibold text-[#111827]">Date:</label>
                        <input
                          type="date"
                          value={callsDateFilter}
                          onChange={(e) => setCallsDateFilter(e.target.value)}
                          className="px-2.5 py-1.5 bg-white border border-[#E3E6EA] rounded-[6px] text-[13px] font-normal focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setCallsDateFilter("")}
                          className={`px-2.5 py-1.5 rounded-[6px] text-[13px] font-semibold border cursor-pointer ${
                            callsDateFilter === ""
                              ? "bg-[#063b30] text-white border-[#063b30]"
                              : "bg-white text-[#111827] border-[#E3E6EA] hover:bg-[#F6F7F9]"
                          }`}
                        >
                          All dates
                        </button>
                        <button
                          type="button"
                          onClick={() => setCallsDateFilter(getHospitalDutyDateClient())}
                          className="px-2.5 py-1.5 rounded-[6px] text-[13px] font-semibold bg-white text-[#111827] border border-[#E3E6EA] hover:bg-[#F6F7F9] cursor-pointer"
                        >
                          Today
                        </button>
                      </div>

                      {/* Search Bar */}
                      <div className="relative flex-1 min-w-[180px]">
                        <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-2.5 pointer-events-none" />
                        <input
                          type="text"
                          value={callsSearch}
                          onChange={(e) => setCallsSearch(e.target.value)}
                          placeholder="Search room, patient, doctor..."
                          className="w-full pl-9 pr-3 py-1.5 bg-white border border-[#E3E6EA] rounded-[6px] text-[13px] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Department Filter */}
                      <select
                        value={callsDeptFilter}
                        onChange={(e) => setCallsDeptFilter(e.target.value)}
                        className="w-full sm:w-auto max-w-full px-3 py-1.5 bg-white border border-[#E3E6EA] rounded-[6px] text-[13px] font-normal focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 focus:outline-none cursor-pointer"
                      >
                        <option value="All">All specialties</option>
                        {CANONICAL_SPECIALTIES.map(s => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>

                      {/* Status Filter */}
                      <select
                        value={callsStatusFilter}
                        onChange={(e) => setCallsStatusFilter(e.target.value)}
                        className="w-full sm:w-auto max-w-full px-3 py-1.5 bg-white border border-[#E3E6EA] rounded-[6px] text-[13px] font-normal focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 focus:outline-none cursor-pointer"
                      >
                        <option value="All">All statuses</option>
                        <option value="dispatched">Dispatched</option>
                        <option value="no_doctor_present">No doctor present</option>
                        <option value="failed">Failed</option>
                      </select>
                    </div>
                  </div>

                  {/* Doctor Calls Table */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[13px]">
                        <thead className="bg-[#F6F7F9] border-b border-[#E3E6EA] text-[#111827] font-semibold text-[13px]">
                          <tr>
                            <th className="py-3 px-4">Time</th>
                            <th className="py-3 px-4">Room</th>
                            <th className="py-3 px-4">Specialty</th>
                            <th className="py-3 px-4">Patient</th>
                            <th className="py-3 px-4">Doctor</th>
                            <th className="py-3 px-4">Status</th>
                            <th className="py-3 px-4 text-center">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3E6EA]">
                          {loadingDoctorCalls && doctorCalls.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="p-0">
                                <TableSkeleton rows={5} cols={7} />
                              </td>
                            </tr>
                          ) : doctorCalls.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-6">
                                <EmptyState
                                  icon={PhoneCall}
                                  title="No doctor calls recorded"
                                  description={
                                    callsDateFilter || callsSearch || callsDeptFilter !== "All" || callsStatusFilter !== "All"
                                      ? "No recorded calls match current filter criteria."
                                      : "Incoming calls from WhatsApp group will appear here."
                                  }
                                  actionLabel={
                                    callsDateFilter || callsSearch || callsDeptFilter !== "All" || callsStatusFilter !== "All"
                                      ? "Show all calls"
                                      : undefined
                                  }
                                  onAction={() => {
                                    setCallsDateFilter("");
                                    setCallsSearch("");
                                    setCallsDeptFilter("All");
                                    setCallsStatusFilter("All");
                                  }}
                                />
                              </td>
                            </tr>
                          ) : (
                            doctorCalls.map((call) => {
                              const createdDate = new Date(call.createdAt);
                              const timeStr = isNaN(createdDate.getTime()) ? call.createdAt : createdDate.toLocaleTimeString("en-US", {
                                hour: "2-digit",
                                minute: "2-digit",
                                hour12: true
                              });

                              return (
                                <tr key={call.id} className="hover:bg-[#F6F7F9]/60 transition-colors">
                                  <td className="py-3 px-4 font-mono text-[#111827] whitespace-nowrap">
                                    <div className="font-semibold">{timeStr}</div>
                                    <div className="text-[13px] text-[#4B5563]">{call.callDate}</div>
                                  </td>

                                  <td className="py-3 px-4">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] text-[13px] font-semibold bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-mono">
                                      Room {call.room}
                                    </span>
                                  </td>

                                  <td className="py-3 px-4">
                                    <div className="font-semibold text-[#111827]">{call.department}</div>
                                    {call.rawDepartment && call.rawDepartment !== call.department && (
                                      <div className="text-[13px] text-[#4B5563] arabic-font">{call.rawDepartment}</div>
                                    )}
                                  </td>

                                  <td className="py-3 px-4">
                                    <div className="font-semibold text-[#111827]">{call.patientName}</div>
                                    <div className="text-[13px] text-[#4B5563] font-mono mt-0.5">
                                      ID: {call.patientBarcode}
                                      {call.admittingPhysician && call.admittingPhysician !== "N/A" ? ` · Adm: ${call.admittingPhysician}` : ""}
                                    </div>
                                    {call.callerName && call.callerName !== "N/A" && (
                                      <div className="text-[13px] text-[#4B5563]">By: {call.callerName}</div>
                                    )}
                                  </td>

                                  <td className="py-3 px-4">
                                    {call.dispatchedDoctors && call.dispatchedDoctors.length > 0 ? (
                                      <div className="space-y-1">
                                        {call.dispatchedDoctors.map((doc: any, dIdx: number) => (
                                          <div key={dIdx} className="flex items-center gap-1.5 flex-wrap">
                                            <span className="font-semibold text-[#111827]">{doc.name}</span>
                                            {doc.phone && (
                                              <span className="font-mono text-[13px] text-[#4B5563] bg-[#F6F7F9] px-1.5 py-0.5 rounded-[4px] border border-[#E3E6EA]">
                                                {doc.phone}
                                              </span>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <span className="text-amber-800 text-[13px] font-normal">
                                        No doctor checked in
                                      </span>
                                    )}
                                  </td>

                                  <td className="py-3 px-4 whitespace-nowrap">
                                    {call.status === "dispatched" ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[13px] font-normal bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA]">
                                        <Check className="w-3.5 h-3.5 text-[#063b30]" />
                                        Dispatched
                                      </span>
                                    ) : call.status === "no_doctor_present" ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[13px] font-normal bg-amber-50 text-amber-900 border border-amber-200">
                                        No doctor present
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[13px] font-normal bg-rose-50 text-rose-800 border border-rose-200">
                                        Failed
                                      </span>
                                    )}
                                  </td>

                                  <td className="py-3 px-4 text-center whitespace-nowrap">
                                    <button
                                      onClick={() => handleRedispatchCall(call.id)}
                                      disabled={redispatchingCallId === call.id}
                                      className="px-2.5 py-1.5 bg-[#063b30] hover:bg-[#042d24] text-white text-[13px] font-semibold rounded-[6px] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                                      title="Re-check active doctors and re-send alert to WhatsApp group"
                                    >
                                      {redispatchingCallId === call.id ? (
                                        <>
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                          <span>Sending...</span>
                                        </>
                                      ) : (
                                        <>
                                          <Send className="w-3.5 h-3.5" />
                                          <span>Re-dispatch</span>
                                        </>
                                      )}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : adminTab === "prayer" ? (
                /* ======================================================= */
                /*             PRAYER TIMES WHATSAPP AUTOMATION TAB         */
                /* ======================================================= */
                <div className="space-y-5">
                  {/* Top Header Banner */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5">
                    <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-[16px] font-semibold text-[#111827]">Alexandria prayer times automation</h3>
                          <span className="text-[13px] font-normal text-[#4B5563]">
                            {prayerStatus?.isPaused ? "· Paused" : "· Active"}
                          </span>
                          <span className="text-[13px] font-mono text-[#4B5563]">
                            · Flag: {prayerStatus?.enabled ? "ON" : "OFF"}
                          </span>
                          {(() => {
                            const nextPrayer = getNextAlexandriaPrayer();
                            if (!nextPrayer) return null;
                            const h = Math.floor(nextPrayer.minutesLeft / 60);
                            const m = nextPrayer.minutesLeft % 60;
                            const countdownStr = h > 0 ? `${h}h ${m}m` : `${m}m`;
                            return (
                              <span className="text-[13px] font-semibold text-[#063b30] font-mono tabular-nums">
                                · Next: {nextPrayer.key} in {countdownStr}
                              </span>
                            );
                          })()}
                        </div>
                        <p className="text-[13px] text-[#4B5563] mt-1">
                          Pre-fetches weekly prayer schedule Fridays at 06:00 AM (Africa/Cairo) and sends azan alerts.
                        </p>
                      </div>

                      {/* Top Action Controls */}
                      <div className="flex items-center gap-2 flex-wrap w-full lg:w-auto">
                        <button
                          onClick={handleTogglePrayerPause}
                          disabled={isTogglingPrayerPause}
                          title={prayerStatus?.isPaused ? "Resume automated prayer notifications" : "Pause all automated prayer notifications"}
                          className={`px-3.5 py-2 rounded-[6px] text-[13px] font-semibold border flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                            prayerStatus?.isPaused
                              ? "bg-[#063b30] hover:bg-[#042d24] text-white border-[#063b30]"
                              : "bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300"
                          }`}
                        >
                          {isTogglingPrayerPause ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : prayerStatus?.isPaused ? (
                            <Play className="w-4 h-4" />
                          ) : (
                            <Pause className="w-4 h-4" />
                          )}
                          <span>{prayerStatus?.isPaused ? "Resume automation" : "Pause automation"}</span>
                        </button>

                        <button
                          onClick={handleTriggerPrayerFetch}
                          disabled={isTriggeringPrayerFetch}
                          title="Pre-fetch Alexandria Egypt prayer times for the upcoming week from Aladhan API"
                          className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] rounded-[6px] text-[13px] font-semibold border border-[#E3E6EA] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw className={`w-4 h-4 text-[#4B5563] ${isTriggeringPrayerFetch ? "animate-spin" : ""}`} />
                          <span>{isTriggeringPrayerFetch ? "Fetching..." : "Fetch upcoming week"}</span>
                        </button>

                        <button
                          onClick={handleSendPrayerTest}
                          disabled={isSendingPrayerTest}
                          title="Send a sample [TEST] notification formatted in 12-hour Arabic to WhatsApp group"
                          className="px-3.5 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] rounded-[6px] text-[13px] font-semibold border border-[#E3E6EA] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          {isSendingPrayerTest ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Send className="w-4 h-4 text-[#4B5563]" />
                          )}
                          <span>{isSendingPrayerTest ? "Sending..." : "Send test"}</span>
                        </button>

                        <button
                          onClick={fetchPrayerStatus}
                          disabled={loadingPrayerStatus}
                          className="p-2 bg-white hover:bg-[#F6F7F9] text-[#111827] rounded-[6px] border border-[#E3E6EA] cursor-pointer"
                          title="Refresh status"
                        >
                          <RefreshCw className={`w-4 h-4 ${loadingPrayerStatus ? "animate-spin" : ""}`} />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* PAUSED WARNING BANNER */}
                  {prayerStatus?.isPaused && (
                    <div className="bg-amber-50 border border-amber-300 rounded-[6px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex-1">
                        <h4 className="text-[14px] font-semibold text-amber-950">Prayer time automation is paused</h4>
                        <p className="text-[13px] text-amber-900 mt-0.5">
                          Automated prayer fetching and azan notifications are paused. Check-ins and doctor calls are unaffected.
                        </p>
                      </div>
                      <button
                        onClick={handleTogglePrayerPause}
                        disabled={isTogglingPrayerPause}
                        className="px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white rounded-[6px] text-[13px] font-semibold shrink-0 cursor-pointer"
                      >
                        Resume now
                      </button>
                    </div>
                  )}

                  {/* FEEDBACK ALERT */}
                  {prayerActionFeedback && (
                    <div
                      className={`p-3.5 rounded-[6px] border flex items-center justify-between text-[13px] font-normal ${
                        prayerActionFeedback.type === "success"
                          ? "bg-emerald-50 text-emerald-900 border-emerald-200"
                          : "bg-rose-50 text-rose-900 border-rose-200"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {prayerActionFeedback.type === "success" ? (
                          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        )}
                        <span>{prayerActionFeedback.message}</span>
                      </div>
                      <button
                        onClick={() => setPrayerActionFeedback(null)}
                        className="text-[#4B5563] hover:text-[#111827] p-1 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {/* PLAIN FIGURES ROW */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E3E6EA]">
                    <div className="px-5 py-4">
                      <div className="text-[20px] font-semibold font-mono text-[#111827] tabular-nums">
                        {prayerStatus?.cairo_time || "--:--:--"}
                      </div>
                      <div className="text-[13px] text-[#4B5563] mt-0.5">
                        Cairo time · {prayerStatus?.today?.date || "Today"}
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[18px] font-semibold text-[#111827]">
                        Alexandria, Egypt
                      </div>
                      <div className="text-[13px] text-[#4B5563] mt-0.5">
                        Target city (Method 5)
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[20px] font-semibold font-mono text-[#111827] tabular-nums">
                        {prayerStatus?.upcoming_days_cached ?? 0} days
                      </div>
                      <div className="text-[13px] text-[#4B5563] mt-0.5">
                        Advance schedule cached
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[20px] font-semibold text-[#111827] tabular-nums">
                        {(prayerStatus?.selected_groups ?? []).length} of {prayerStatus?.configured_groups_count || 3}
                      </div>
                      <div className="text-[13px] text-[#4B5563] mt-0.5">
                        WhatsApp groups active
                      </div>
                    </div>
                  </div>

                  {/* WHATSAPP TARGET GROUPS MULTI-SELECTION CARD */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E3E6EA]">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-semibold text-[#111827] text-[15px]">
                            Target WhatsApp groups
                          </h4>
                          <span className="text-[13px] font-normal text-[#4B5563]">
                            ({(prayerStatus?.selected_groups || []).length} of {(prayerStatus?.available_groups || []).length || 3} active)
                          </span>
                          {isUpdatingPrayerGroups && (
                            <span className="text-[13px] text-[#063b30] flex items-center gap-1 font-normal">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving...
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSelectAllPrayerGroups(true)}
                          disabled={isUpdatingPrayerGroups}
                          className="px-3 py-1.5 text-[13px] font-semibold text-[#111827] bg-white hover:bg-[#F6F7F9] border border-[#E3E6EA] rounded-[6px] cursor-pointer"
                        >
                          Select all
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectAllPrayerGroups(false)}
                          disabled={isUpdatingPrayerGroups}
                          className="px-3 py-1.5 text-[13px] font-semibold text-[#111827] bg-white hover:bg-[#F6F7F9] border border-[#E3E6EA] rounded-[6px] cursor-pointer"
                        >
                          Deselect all
                        </button>
                      </div>
                    </div>

                    {/* Groups List */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {(prayerStatus?.available_groups && prayerStatus.available_groups.length > 0
                        ? prayerStatus.available_groups
                        : [
                            { id: "Elite Buzz Group", name: "Elite Buzz Group", sourceEnv: "WHATSAPP_ELITE_BUZZ_GROUP_ID" },
                            { id: "Doctor Call Group", name: "Doctor Call Group", sourceEnv: "WHATSAPP_DOCTOR_CALL_GROUP_ID" },
                          ]
                      ).map((group, idx) => {
                        const isSelected = (prayerStatus?.selected_groups ?? []).includes(group.id);

                        return (
                          <div
                            key={group.id}
                            onClick={() => handleTogglePrayerGroup(group.id)}
                            className={`p-3.5 rounded-[6px] border cursor-pointer flex flex-col justify-between gap-2.5 ${
                              isSelected
                                ? "bg-white border-[#063b30]"
                                : "bg-[#F6F7F9] border-[#E3E6EA] opacity-75 hover:opacity-100"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2 pointer-events-none select-none min-w-0">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  readOnly
                                  className="w-4 h-4 rounded text-[#063b30] border-[#9CA3AF] accent-[#063b30] pointer-events-none shrink-0"
                                />
                                <span className="font-semibold text-[#111827] text-[13px] truncate">
                                  {group.name || `WhatsApp Group #${idx + 1}`}
                                </span>
                              </div>

                              <span className="text-[13px] font-normal text-[#4B5563] shrink-0">
                                {isSelected ? "Included" : "Excluded"}
                              </span>
                            </div>

                            <div className="text-[13px] font-mono text-[#4B5563] truncate bg-[#F6F7F9] px-2.5 py-1 rounded-[4px] border border-[#E3E6EA]">
                              {group.id}
                            </div>

                            <div className="flex items-center justify-between pt-1 border-t border-[#E3E6EA]">
                              <span className="text-[13px] text-[#4B5563] font-mono truncate">
                                {group.sourceEnv}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTestSpecificPrayerGroup(group.id);
                                }}
                                disabled={testingGroupId === group.id}
                                className="text-[13px] font-semibold text-[#063b30] flex items-center gap-1 hover:underline cursor-pointer shrink-0"
                                title={`Send test notification specifically to ${group.id}`}
                              >
                                {testingGroupId === group.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Send className="w-3.5 h-3.5" />
                                )}
                                <span>Test group</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {(prayerStatus?.selected_groups ?? []).length === 0 && (
                      <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-[6px] text-[13px] text-amber-950">
                        All groups are excluded. Mark at least one group above to send prayer alerts.
                      </div>
                    )}
                  </div>

                  {/* TODAY'S PRAYER SCHEDULE & NOTIFICATION STATUS */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden">
                    <div className="p-4 sm:p-5 border-b border-[#E3E6EA] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h4 className="font-semibold text-[#111827] text-[15px]">
                          Today&apos;s Alexandria prayer schedule
                        </h4>
                      </div>
                      <span className="text-[13px] font-mono font-normal text-[#4B5563]">
                        {prayerStatus?.today?.date || "Today"}
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[13px]">
                        <thead className="bg-[#F6F7F9] border-b border-[#E3E6EA] text-[#111827] font-semibold">
                          <tr>
                            <th className="py-3 px-4">Prayer</th>
                            <th className="py-3 px-4">Identifier</th>
                            <th className="py-3 px-4">12-hour time</th>
                            <th className="py-3 px-4">24-hour</th>
                            <th className="py-3 px-4">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3E6EA]">
                          {["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"].map((prayerKey) => {
                            const info = PRAYER_DISPLAY_MAP[prayerKey] || { ar: prayerKey, en: prayerKey, Icon: Moon };
                            const timeRecord = prayerStatus?.today?.times?.find((t) => t.prayer === prayerKey);
                            const notifRecord = prayerStatus?.today?.notifications?.find((n) => n.prayer === prayerKey);

                            const time24 = timeRecord?.prayer_time ? String(timeRecord.prayer_time).substring(0, 5) : "--:--";
                            const time12 = timeRecord?.prayer_time ? formatPrayer12Hour(timeRecord.prayer_time) : "--:--";

                            const isPastPrayer = (() => {
                              if (!timeRecord?.prayer_time || !prayerStatus?.cairo_time) return false;
                              const [cH, cM] = prayerStatus.cairo_time.split(":").map((v) => parseInt(v, 10));
                              const [pH, pM] = timeRecord.prayer_time.split(":").map((v) => parseInt(v, 10));
                              if (isNaN(cH) || isNaN(pH)) return false;
                              return cH * 60 + cM > pH * 60 + pM + 2;
                            })();

                            return (
                              <tr key={prayerKey} className="hover:bg-[#F6F7F9]/60">
                                <td className="py-3 px-4 font-semibold text-[#111827] text-[14px]">
                                  {info.ar}
                                </td>
                                <td className="py-3 px-4 font-mono text-[#4B5563]">
                                  {info.en}
                                </td>
                                <td className="py-3 px-4 font-semibold text-[#111827] text-[14px] font-mono">
                                  {time12}
                                </td>
                                <td className="py-3 px-4 font-mono text-[#4B5563]">
                                  {time24}
                                </td>
                                <td className="py-3 px-4">
                                  {prayerStatus?.isPaused ? (
                                    <span className="bg-amber-50 text-amber-900 font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-amber-200">
                                      Paused
                                    </span>
                                  ) : notifRecord?.status === "sent" ? (
                                    <span className="bg-[#F6F7F9] text-[#111827] font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-[#E3E6EA]">
                                      Sent {notifRecord.sent_at ? `(${new Date(notifRecord.sent_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" })})` : ""}
                                    </span>
                                  ) : notifRecord?.status === "sending" ? (
                                    <span className="bg-[#F6F7F9] text-[#111827] font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-[#E3E6EA]">
                                      Sending...
                                    </span>
                                  ) : notifRecord?.status === "skipped" ? (
                                    <span className="bg-amber-50 text-amber-900 font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-amber-200">
                                      Excluded
                                    </span>
                                  ) : isPastPrayer ? (
                                    <span className="bg-[#F6F7F9] text-[#4B5563] font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-[#E3E6EA]">
                                      Past
                                    </span>
                                  ) : (
                                    <span className="bg-[#F6F7F9] text-[#111827] font-normal px-2 py-0.5 rounded-[4px] text-[13px] border border-[#E3E6EA]">
                                      Scheduled
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* BOTTOM ROW: MESSAGE PREVIEW & DATABASE INFO */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="font-semibold text-[#111827] text-[15px]">
                          WhatsApp notification preview (12h)
                        </h4>
                        <span className="text-[13px] font-normal text-[#4B5563]">
                          Arabic text
                        </span>
                      </div>
                      <div className="bg-[#F6F7F9] border border-[#E3E6EA] rounded-[6px] p-3.5 text-[#111827] text-[14px]">
                        <div className="text-right" dir="rtl" lang="ar">
                          <p className="font-semibold text-[#111827] text-[15px]">حان الآن موعد أذان الظهر بتوقيت الإسكندرية</p>
                          <p className="font-normal text-[#4B5563] text-[14px] mt-1 font-mono">12:44 م</p>
                        </div>
                      </div>
                      <div className="text-[13px] text-[#4B5563] space-y-1">
                        <p>Fajr: <span className="arabic-font" dir="rtl" lang="ar">حان الآن موعد أذان الفجر بتوقيت الإسكندرية</span></p>
                        <p>Dhuhr: <span className="arabic-font" dir="rtl" lang="ar">حان الآن موعد أذان الظهر بتوقيت الإسكندرية</span></p>
                        <p>Asr: <span className="arabic-font" dir="rtl" lang="ar">حان الآن موعد أذان العصر بتوقيت الإسكندرية</span></p>
                        <p>Maghrib: <span className="arabic-font" dir="rtl" lang="ar">حان الآن موعد أذان المغرب بتوقيت الإسكندرية</span></p>
                        <p>Isha: <span className="arabic-font" dir="rtl" lang="ar">حان الآن موعد أذان العشاء بتوقيت الإسكندرية</span></p>
                      </div>
                    </div>

                    <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="font-semibold text-[#111827] text-[15px]">
                          Supabase tables setup
                        </h4>
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(PRAYER_MIGRATION_SQL);
                            setCopiedPrayerSql(true);
                            setTimeout(() => setCopiedPrayerSql(false), 2500);
                          }}
                          className="px-3 py-1.5 bg-[#063b30] hover:bg-[#042d24] text-white rounded-[6px] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          {copiedPrayerSql ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Copied SQL</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy SQL</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[13px] text-[#4B5563]">
                        Uses two tables in Supabase with atomic row-locking:
                      </p>
                      <ul className="text-[13px] text-[#111827] space-y-1.5 font-mono bg-[#F6F7F9] p-3 rounded-[6px] border border-[#E3E6EA]">
                        <li>prayer_times: weekly pre-fetched Alexandria times</li>
                        <li>prayer_notifications: atomic dispatch &amp; deduplication</li>
                      </ul>
                    </div>
                  </div>
                </div>
              ) : (
                /* ======================================================= */
                /*               ACTIVE ROSTER & OPERATIONS TAB            */
                /* ======================================================= */
                <div className="space-y-5">
                  {/* Historical & Date-Specific Roster Selector Bar */}
                  <div className={`rounded-[8px] border p-4 sm:p-5 ${
                    rosterDateFilter
                      ? "bg-amber-50/70 border-amber-300"
                      : "bg-white border-[#E3E6EA]"
                  }`}>
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13px] font-semibold text-[#111827]">
                            {rosterDateFilter
                              ? activeTodaySheetDate && rosterDateFilter > activeTodaySheetDate
                                ? "Upcoming weekly schedule"
                                : "Date sheet editor"
                              : "Live today roster"}
                          </span>
                          {rosterDateFilter && (
                            <span className="text-[13px] font-normal px-2 py-0.5 rounded-[4px] border border-amber-300 bg-white text-[#111827]">
                              {rosterDateFilter}
                            </span>
                          )}
                          {!rosterDateFilter && activeTodaySheetDate && (
                            <span className="text-[13px] font-normal text-[#4B5563]">
                              · {activeTodaySheetDate}
                            </span>
                          )}
                        </div>
                        <h3 className="text-[16px] font-semibold text-[#111827] mt-1">
                          {rosterDateFilter
                            ? (() => {
                                const matched = rosterDatesList.find((d) => d.date === rosterDateFilter);
                                return matched
                                  ? `${matched.englishWeekday} (${matched.arabicWeekday}) — ${matched.formattedDate}`
                                  : `Sheet for ${rosterDateFilter}`;
                              })()
                            : "Active physician roster"}
                        </h3>
                      </div>

                      {/* Date Navigation & Add Doctor Controls */}
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        {/* Quick Past Sheet Dates Dropdown */}
                        <select
                          id="roster-quick-date-select"
                          aria-label="Select sheet date from history"
                          value={rosterDateFilter}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRosterDateFilter(val);
                            if (val) {
                              fetchCheckinsForDate(val);
                            } else {
                              fetchCheckins();
                            }
                          }}
                          className="w-full sm:w-auto max-w-full min-w-0 bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-3 py-2 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                        >
                          <option value="">
                            Live today ({activeTodaySheetDate || "Current"}) — {checkins.length} doctors
                          </option>
                          {rosterDatesList.map((item) => (
                            <option key={`roster-date-opt-${item.date}`} value={item.date}>
                              {item.date} ({item.englishWeekday}) — {item.doctorsCount} {item.doctorsCount === 1 ? "doctor" : "doctors"}
                              {item.isToday ? " [Today]" : item.isUpcoming ? " [Upcoming]" : ""}
                            </option>
                          ))}
                        </select>

                        <div className="flex items-center gap-1.5">
                          {/* Previous Day Button */}
                          <button
                            id="roster-prev-day-btn"
                            type="button"
                            onClick={() => {
                              const nextDate = shiftIsoDateByDays(rosterDateFilter || activeTodaySheetDate, -1);
                              setRosterDateFilter(nextDate);
                              fetchCheckinsForDate(nextDate);
                            }}
                            className="p-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] rounded-[6px] cursor-pointer"
                            title="Previous Day"
                            aria-label="Previous Day"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>

                          {/* Exact Calendar Date Input */}
                          <input
                            id="roster-date-picker"
                            type="date"
                            aria-label="Pick exact roster date"
                            value={rosterDateFilter || activeTodaySheetDate}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (!val) {
                                setRosterDateFilter("");
                                fetchCheckins();
                              } else {
                                setRosterDateFilter(val);
                                fetchCheckinsForDate(val);
                              }
                            }}
                            className="bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-2.5 py-1.5 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                          />

                          {/* Next Day Button */}
                          <button
                            id="roster-next-day-btn"
                            type="button"
                            onClick={() => {
                              const nextDate = shiftIsoDateByDays(rosterDateFilter || activeTodaySheetDate, 1);
                              setRosterDateFilter(nextDate);
                              fetchCheckinsForDate(nextDate);
                            }}
                            className="p-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] rounded-[6px] cursor-pointer"
                            title="Next Day"
                            aria-label="Next Day"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Return to Live Today Button */}
                        {rosterDateFilter && (
                          <button
                            id="roster-live-today-btn"
                            type="button"
                            onClick={() => {
                              setRosterDateFilter("");
                              fetchCheckins();
                            }}
                            className="px-3 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold text-[13px] rounded-[6px] cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                            title="Switch back to Live Today Roster"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-[#4B5563]" />
                            <span>Live today</span>
                          </button>
                        )}

                        {/* Add Doctor to Selected Date (or Today) Button */}
                        <button
                          id="add-doctor-to-date-btn"
                          type="button"
                          onClick={handleOpenAddCheckinModal}
                          className="px-3.5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] rounded-[6px] cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                          title="Add a doctor check-in to this date and sync across all sheets"
                        >
                          <Plus className="w-4 h-4" />
                          <span>{rosterDateFilter ? `Add doctor to ${rosterDateFilter}` : "Add doctor check-in"}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Plain Figures Row */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E3E6EA]">
                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">
                        {activeRosterCheckins.length}
                      </div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">
                        {rosterDateFilter ? `Physicians on duty (${rosterDateFilter})` : "Physicians on duty"}
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">
                        {activeRosterCheckins.reduce((acc, curr) => acc + curr.shifts.length, 0)}
                      </div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">
                        Shifts scheduled
                      </div>
                    </div>

                    <div className="px-5 py-4">
                      <div className="text-[22px] font-semibold text-[#111827] tabular-nums">
                        {uniqueDepts.length}
                      </div>
                      <div className="text-[13px] font-normal text-[#4B5563] mt-0.5">
                        Departments active
                      </div>
                    </div>
                  </div>

                  {/* Specialty Attendance Compact List */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-[#E3E6EA] flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-semibold text-[#111827] text-[15px]">
                          Specialty attendance {rosterDateFilter ? `(${rosterDateFilter})` : ""}
                        </h3>
                        {adminDeptFilter !== "All" && (
                          <button
                            type="button"
                            onClick={() => setAdminDeptFilter("All")}
                            className="text-[13px] font-normal text-[#111827] bg-[#F6F7F9] hover:bg-slate-200/70 px-2.5 py-0.5 rounded-[6px] border border-[#E3E6EA] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <span>Filtered: {adminDeptFilter}</span>
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <span className="text-[13px] font-normal text-[#4B5563]">
                        {uniqueDepts.length} active · Click row to filter
                      </span>
                    </div>

                    {activeRosterCheckins.length === 0 ? (
                      <p className="text-[14px] text-[#4B5563] text-center py-6 px-4">
                        {rosterDateFilter
                          ? `No doctors recorded on ${rosterDateFilter}.`
                          : "No active doctors checked in today."}
                      </p>
                    ) : (
                      <div className="divide-y divide-[#E3E6EA]">
                        {uniqueDepts.map((dept, idx) => {
                          const deptCheckins = activeRosterCheckins.filter((c) => c.department === dept);
                          const count = deptCheckins.length;
                          const isActiveDept = adminDeptFilter === dept;

                          const shiftCounts: { [key: string]: number } = {};
                          deptCheckins.forEach((c) => {
                            c.shifts.forEach((sh) => {
                              shiftCounts[sh] = (shiftCounts[sh] || 0) + 1;
                            });
                          });

                          return (
                            <button
                              type="button"
                              key={`stat-dept-${dept}-${idx}`}
                              onClick={() => setAdminDeptFilter(isActiveDept ? "All" : dept)}
                              aria-pressed={isActiveDept}
                              className={`w-full text-left px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer transition-colors ${
                                isActiveDept ? "bg-[#F6F7F9]" : "bg-white hover:bg-[#F6F7F9]/70"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={`text-[14px] font-semibold truncate ${isActiveDept ? "text-[#063b30]" : "text-[#111827]"}`}>
                                  {dept}
                                </span>
                                {isActiveDept && (
                                  <span className="text-[13px] font-semibold text-[#063b30] shrink-0">
                                    · Active filter
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-3 shrink-0">
                                <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#4B5563]">
                                  {Object.entries(shiftCounts).map(([shiftName, shiftCount], sIdx) => {
                                    const labelAr = SHIFT_MAP_AR[shiftName] || shiftName;
                                    return (
                                      <span key={`stat-shift-${shiftName}-${sIdx}`} className="tabular-nums">
                                        {labelAr}: {shiftCount}
                                      </span>
                                    );
                                  })}
                                </div>
                                <span className="text-[14px] font-semibold text-[#111827] tabular-nums min-w-[2.5rem] text-right">
                                  {count}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Controls and Export Action Row */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4">
                      
                      <div className="flex flex-col sm:flex-row gap-2.5 flex-1 min-w-0">
                        {/* ID / Name search */}
                        <div className="relative flex-1 min-w-0">
                          <input
                            id="admin-search-input"
                            type="text"
                            placeholder="Filter by ID or name..."
                            value={adminSearch}
                            onChange={(e) => setAdminSearch(e.target.value)}
                            className="w-full pl-9 pr-4 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                          />
                          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        {/* Department dropdown */}
                        <select
                          id="admin-dept-filter"
                          value={adminDeptFilter}
                          onChange={(e) => setAdminDeptFilter(e.target.value)}
                          className="w-full sm:w-auto max-w-full bg-white border border-[#E3E6EA] text-[#111827] font-normal text-[13px] px-3 py-2 rounded-[6px] outline-none focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 cursor-pointer"
                        >
                          <option value="All">All departments</option>
                          {uniqueDepts.map((d, idx) => (
                            <option key={`fltr-dept-${d}-${idx}`} value={d}>{d}</option>
                          ))}
                        </select>
                      </div>

                      {/* Shift Filter */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { id: "All", label: "All shifts" },
                          { id: "Morning shift", label: "Morning" },
                          { id: "Evening shift", label: "Evening" },
                          { id: "Night shift", label: "Night" },
                          { id: "24h", label: "24h duty" }
                        ].map((opt) => (
                          <button
                            key={`shift-pill-${opt.id}`}
                            type="button"
                            onClick={() => setAdminShiftFilter(opt.id)}
                            className={`px-2.5 py-1.5 rounded-[6px] text-[13px] font-semibold border cursor-pointer ${
                              adminShiftFilter === opt.id
                                ? "bg-[#063b30] text-white border-[#063b30]"
                                : "bg-white text-[#111827] border-[#E3E6EA] hover:bg-[#F6F7F9]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Actions (Daily & Monthly Operations) */}
                    <div className="pt-3 border-t border-[#E3E6EA] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#4B5563]">
                          {rosterDateFilter ? "Date:" : "Daily:"}
                        </span>
                        <button
                          id="download-report-btn"
                          onClick={downloadCSVReport}
                          disabled={activeRosterCheckins.length === 0 || isDownloadingDaily}
                          className="bg-[#063b30] hover:bg-[#042d24] text-white font-semibold text-[13px] py-2 px-3 rounded-[6px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title={rosterDateFilter ? `Download spreadsheet for ${rosterDateFilter}` : "Download today's spreadsheet"}
                        >
                          {isDownloadingDaily ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <FileSpreadsheet className="w-4 h-4" />
                          )}
                          <span>
                            {isDownloadingDaily
                              ? "Downloading..."
                              : rosterDateFilter
                                ? `Download ${rosterDateFilter} XLS`
                                : "Download today XLS"}
                          </span>
                        </button>

                        <button
                          id="send-whatsapp-report-btn"
                          onClick={handleSendWhatsAppSheet}
                          disabled={isSendingWhatsApp}
                          className="bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold text-[13px] py-2 px-3 rounded-[6px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title={rosterDateFilter ? `Send ${rosterDateFilter} spreadsheet directly to the WhatsApp group` : "Send today's spreadsheet directly to the WhatsApp group"}
                        >
                          {isSendingWhatsApp ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Send className="w-4 h-4 text-[#4B5563]" />
                          )}
                          <span>
                            {isSendingWhatsApp
                              ? "Sending..."
                              : rosterDateFilter
                                ? `Send ${rosterDateFilter} to WhatsApp`
                                : "Send to WhatsApp"}
                          </span>
                        </button>
                        
                        <button
                          id="clear-all-records-btn"
                          onClick={handleClearAllCheckins}
                          disabled={isDownloadingDaily || isSendingWhatsApp}
                          className="bg-white hover:bg-rose-50 text-rose-700 font-semibold text-[13px] py-2 px-3 rounded-[6px] border border-rose-200 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title="Clear All Submissions for today only"
                        >
                          Reset today
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#4B5563]">Monthly:</span>
                        <button
                          id="download-monthly-report-btn"
                          onClick={downloadMonthlyCSVReport}
                          disabled={isDownloadingMonthly}
                          className="bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold text-[13px] py-2 px-3 rounded-[6px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title="Download monthly cumulative sheet (30-day rolling roster)"
                        >
                          {isDownloadingMonthly ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <FileSpreadsheet className="w-4 h-4 text-[#4B5563]" />
                          )}
                          <span>{isDownloadingMonthly ? "Downloading..." : "Download monthly XLS"}</span>
                        </button>
                        
                        <button
                          id="clear-monthly-records-btn"
                          onClick={handleClearMonthlyCheckins}
                          disabled={isDownloadingMonthly}
                          className="bg-white hover:bg-amber-50 text-amber-900 font-semibold text-[13px] py-2 px-3 rounded-[6px] border border-amber-300 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title="Reset monthly cumulative sheet database"
                        >
                          Reset monthly
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Persistent Physician Directory & Phone Manager Card */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setIsPhoneManagerExpanded((prev) => !prev)}
                      className="w-full px-5 py-3.5 flex items-center justify-between gap-2 hover:bg-[#F6F7F9] transition-colors cursor-pointer"
                      aria-expanded={isPhoneManagerExpanded}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Phone className="w-4 h-4 text-[#4B5563] shrink-0" />
                        <span className="font-semibold text-[#111827] text-[15px] truncate">Physician phone directory</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#063b30] shrink-0">
                        <span>{isPhoneManagerExpanded ? "Hide" : "Expand"}</span>
                        {isPhoneManagerExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </div>
                    </button>

                    {isPhoneManagerExpanded && (
                    <div className="p-5 pt-4 border-t border-[#E3E6EA]">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                      {/* Left Column: Search & Select Doctor */}
                      <div className="space-y-2.5">
                        <label htmlFor="directory-search-input" className="text-[14px] font-semibold text-[#111827] block">
                          Search physician database (ID or name)
                        </label>
                        <div className="relative">
                          <input
                            id="directory-search-input"
                            type="text"
                            placeholder="Search by ID or name..."
                            value={directorySearch}
                            onChange={(e) => setDirectorySearch(e.target.value)}
                            className="w-full pl-9 pr-4 py-2 bg-white border border-[#E3E6EA] rounded-[6px] text-[14px] text-[#111827] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none"
                          />
                          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        {/* Suggestions list for Directory Search */}
                        <AnimatePresence>
                          {directorySuggestions.length > 0 && (
                            <motion.div
                              initial={{ opacity: 0, y: -4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -4 }}
                              className="bg-white border border-[#E3E6EA] rounded-[6px] shadow-md max-h-48 overflow-y-auto divide-y divide-[#E3E6EA] z-10 relative"
                            >
                              {directorySuggestions.map((doc, idx) => (
                                <button
                                  key={`dir-${doc.id}-${idx}`}
                                  type="button"
                                  onClick={() => handleSelectDirectoryDoctor(doc)}
                                  className="w-full px-3.5 py-2 text-left text-[13px] hover:bg-[#F6F7F9] flex items-center justify-between gap-2 cursor-pointer"
                                >
                                  <div className="truncate">
                                    <span className="font-mono font-normal bg-[#F6F7F9] text-[#111827] px-1.5 py-0.5 rounded-[4px] border border-[#E3E6EA] text-[13px] mr-2">
                                      {doc.id}
                                    </span>
                                    <span className="font-semibold text-[#111827]">{doc.name}</span>
                                  </div>
                                  <span className="text-[#4B5563] font-normal arabic-font text-right shrink-0" dir="rtl" lang="ar">{doc.arabicName}</span>
                                </button>
                              ))}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>

                      {/* Right Column: Update Phone Number Form */}
                      <div className="bg-[#F6F7F9] rounded-[6px] p-4 border border-[#E3E6EA] flex flex-col justify-between">
                        {selectedDirectoryDoctor ? (
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h4 className="text-[14px] font-semibold text-[#111827] truncate">{selectedDirectoryDoctor.name}</h4>
                                <p className="text-[13px] text-[#4B5563] font-mono mt-0.5 truncate">
                                  ID: {selectedDirectoryDoctor.id} · {selectedDirectoryDoctor.department}
                                </p>
                              </div>
                              <span className="text-[13px] font-normal text-[#4B5563] arabic-font shrink-0" dir="rtl" lang="ar">
                                {selectedDirectoryDoctor.arabicName}
                              </span>
                            </div>

                            <div className="space-y-1.5">
                              <label htmlFor="directory-phone-input" className="text-[13px] font-semibold text-[#111827] block">
                                Phone number
                              </label>
                              <div className="flex gap-2">
                                <input
                                  id="directory-phone-input"
                                  type="text"
                                  placeholder="e.g. 01012345678"
                                  value={directoryPhoneInput}
                                  onChange={(e) => setDirectoryPhoneInput(e.target.value)}
                                  className="flex-1 min-w-0 px-3 py-2 bg-white border border-[#E3E6EA] rounded-[6px] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 outline-none text-[#111827] text-[14px] font-normal"
                                />
                                <button
                                  onClick={handleSaveDirectoryPhone}
                                  disabled={isSavingDirectoryPhone}
                                  className="px-4 py-2 bg-[#063b30] hover:bg-[#042d24] text-white text-[13px] font-semibold rounded-[6px] disabled:opacity-50 cursor-pointer"
                                >
                                  {isSavingDirectoryPhone ? "Saving..." : "Save"}
                                </button>
                              </div>
                              {directoryMessage && (
                                <p className="text-[13px] font-normal text-[#063b30] mt-1 flex items-center gap-1">
                                  <CheckCircle className="w-3.5 h-3.5" />
                                  <span>{directoryMessage}</span>
                                </p>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-col items-center justify-center py-4 text-center text-[#4B5563] h-full">
                            <p className="text-[13px] font-normal">Select a physician to edit their phone number.</p>
                          </div>
                        )}
                      </div>
                    </div>
                    </div>
                    )}
                  </div>

                  {/* Check-ins Error Banner */}
                  {checkinsError && (
                    <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3.5 rounded-[6px] flex items-center justify-between text-[13px] font-normal">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>{checkinsError}</span>
                      </div>
                      <button
                        onClick={() => (rosterDateFilter ? fetchCheckinsForDate(rosterDateFilter) : fetchCheckins())}
                        className="px-3 py-1 bg-white border border-rose-300 rounded-[6px] font-semibold hover:bg-rose-100 cursor-pointer text-[13px]"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  {/* Live Roster Summary List */}
                  <div className="bg-white rounded-[8px] border border-[#E3E6EA] overflow-hidden p-4 sm:p-5 space-y-5">
                    <div className="border-b border-[#E3E6EA] pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <h3 className="font-semibold text-[#111827] text-[15px]">
                        {rosterDateFilter
                          ? `Roster for ${rosterDateFilter} by clinic`
                          : "Active roster by clinic"}
                      </h3>
                      <button
                        type="button"
                        onClick={handleOpenAddCheckinModal}
                        className="text-[13px] font-semibold text-[#111827] bg-white hover:bg-[#F6F7F9] px-3 py-1.5 rounded-[6px] border border-[#E3E6EA] flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
                      >
                        <Plus className="w-4 h-4 text-[#4B5563]" />
                        <span>{rosterDateFilter ? `Add doctor to ${rosterDateFilter}` : "Add doctor to today"}</span>
                      </button>
                    </div>

                    {(() => {
                      const grouped: { [key: string]: CheckIn[] } = {};
                      filteredCheckins.forEach((c) => {
                        if (!grouped[c.department]) {
                          grouped[c.department] = [];
                        }
                        grouped[c.department].push(c);
                      });

                      if ((loadingCheckins || loadingDateCheckins) && activeRosterCheckins.length === 0) {
                        return <CardGridSkeleton cards={4} />;
                      }

                      const groupKeys = Object.keys(grouped);
                      if (groupKeys.length === 0) {
                        return (
                          <EmptyState
                            icon={Users}
                            title={
                              adminSearch || adminDeptFilter !== "All"
                                ? "No matching personnel"
                                : rosterDateFilter
                                  ? `No check-ins on ${rosterDateFilter}`
                                  : "No active check-ins"
                            }
                            description={
                              adminSearch || adminDeptFilter !== "All"
                                ? "No personnel match your search query or department filter."
                                : rosterDateFilter
                                  ? `No doctors were recorded on ${rosterDateFilter}.`
                                  : "No doctors have checked in yet today."
                            }
                            actionLabel={
                              adminSearch || adminDeptFilter !== "All"
                                ? "Clear filters"
                                : rosterDateFilter
                                  ? `Add doctor to ${rosterDateFilter}`
                                  : "Add doctor check-in"
                            }
                            onAction={() => {
                              if (adminSearch || adminDeptFilter !== "All") {
                                setAdminSearch("");
                                setAdminDeptFilter("All");
                              } else {
                                handleOpenAddCheckinModal();
                              }
                            }}
                          />
                        );
                      }

                      return (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                          {groupKeys.map((dept, idx) => (
                            <div key={`grp-${dept}-${idx}`} className="space-y-2.5 min-w-0">
                              <div className="flex items-center justify-between border-b border-[#E3E6EA] pb-1.5">
                                <span className="text-[13px] font-semibold text-[#111827]">{dept}</span>
                                <span className="text-[13px] font-normal text-[#4B5563] tabular-nums">{grouped[dept].length}</span>
                              </div>
                              
                              <div className="border border-[#E3E6EA] rounded-[6px] divide-y divide-[#E3E6EA] bg-white overflow-hidden">
                                {grouped[dept].map((c, cIdx) => (
                                  <div key={`chk-${c.id}-${c.timestamp || ''}-${cIdx}`} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px] p-3 bg-white hover:bg-[#F6F7F9]/60">
                                    <div className="flex flex-col gap-1 min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-mono font-normal tabular-nums bg-[#F6F7F9] px-2 py-0.5 rounded-[4px] border border-[#E3E6EA] text-[#111827] text-[13px] shrink-0">{c.id}</span>
                                        <span className="font-semibold text-[#111827] truncate">{c.doctorName}</span>
                                      </div>
                                      <div className="flex items-center gap-3 text-[13px] text-[#4B5563] font-mono tabular-nums flex-wrap">
                                        <span>{formatTimestamp(c.timestamp)}</span>
                                        <div className="flex items-center gap-1">
                                          {c.mobileNumber ? (
                                            <button
                                              type="button"
                                              onClick={() => copyToClipboard(c.mobileNumber || "", `Phone ${c.mobileNumber}`)}
                                              className="flex items-center gap-1 text-[#111827] bg-[#F6F7F9] hover:bg-slate-200/70 px-1.5 py-0.5 rounded-[4px] border border-[#E3E6EA] cursor-pointer"
                                              title="Click to copy phone number"
                                            >
                                              <Phone className="w-3 h-3 text-[#4B5563]" />
                                              <span>{c.mobileNumber}</span>
                                            </button>
                                          ) : (
                                            <span className="text-[13px] text-[#6B7280]">No phone</span>
                                          )}
                                          <button
                                            onClick={() => handleEditCheckedInPhone(c.id, c.mobileNumber || "")}
                                            className="p-1 text-[#4B5563] hover:text-[#111827] hover:bg-[#F6F7F9] rounded-[4px] cursor-pointer"
                                            title="Edit physician phone number"
                                            aria-label={`Edit phone number for Dr. ${c.doctorName}`}
                                          >
                                            <Edit className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                    <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                                      <span className="font-normal text-[#4B5563] arabic-font text-[13px]" dir="rtl" lang="ar">{c.doctorArabicName}</span>
                                      <span className="bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] px-2 py-0.5 rounded-[4px] text-[13px] font-semibold">
                                        {formatShiftsForDisplay(c.shifts)}
                                      </span>
                                      <div className="flex items-center gap-0.5">
                                        <button
                                          id={`edit-checkin-btn-${c.id}`}
                                          onClick={() => handleOpenEditCheckinModal(c)}
                                          className="p-1.5 text-[#4B5563] hover:text-[#111827] hover:bg-[#F6F7F9] rounded-[4px] cursor-pointer"
                                          title="Edit physician check-in details"
                                          aria-label={`Edit check-in for Dr. ${c.doctorName}`}
                                        >
                                          <Edit className="w-4 h-4" />
                                        </button>
                                        <button
                                          onClick={() => handleDeleteCheckin(c.id, c.timestamp)}
                                          className="p-1.5 text-rose-700 hover:bg-rose-50 rounded-[4px] cursor-pointer"
                                          title="Delete physician check-in"
                                          aria-label={`Delete check-in for Dr. ${c.doctorName}`}
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

            </motion.div>
          )}
        </AnimatePresence>

      </main>

      {/* Admin Passcode Modal (Geometric Theme) */}
      <AnimatePresence>
        {showAdminLogin && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-auth-modal-title"
          >
            <motion.div
              initial={{ scale: 0.97 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.97 }}
              className="bg-white rounded-[8px] max-w-sm w-full border border-[#E3E6EA] shadow-lg overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[#E3E6EA] flex items-center justify-between bg-white">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[#111827]" />
                  <span id="admin-auth-modal-title" className="font-semibold text-[#111827] text-[15px]">Admin Access</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowAdminLogin(false);
                    setAdminPasscode("");
                    setAdminError("");
                  }}
                  className="text-[#4B5563] hover:text-[#111827] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-[6px] hover:bg-[#F6F7F9] cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleAdminLogin} className="p-5 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="admin-passcode-input" className="text-[14px] font-semibold text-[#111827] block">Passcode</label>
                  <input
                    id="admin-passcode-input"
                    type="password"
                    placeholder="Enter passcode"
                    value={adminPasscode}
                    onChange={(e) => {
                      setAdminPasscode(e.target.value);
                      if (adminError) setAdminError("");
                    }}
                    className="w-full px-3.5 py-2.5 bg-white border border-[#E3E6EA] rounded-[6px] focus:border-[#063b30] focus:ring-2 focus:ring-[#063b30]/20 text-[#111827] font-normal outline-none text-[15px]"
                    autoFocus
                  />
                </div>

                {adminError && (
                  <p role="alert" aria-live="assertive" className="text-rose-700 font-normal text-[13px] flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{adminError}</span>
                  </p>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAdminLogin(false);
                      setAdminPasscode("");
                      setAdminError("");
                    }}
                    className="px-4 py-2 bg-white hover:bg-[#F6F7F9] text-[#111827] border border-[#E3E6EA] font-semibold rounded-[6px] text-[14px] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    id="admin-submit-passcode"
                    type="submit"
                    className="px-4 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-semibold rounded-[6px] text-[14px] cursor-pointer"
                  >
                    Unlock Access
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Record Confirmation Modal */}
      <AnimatePresence>
        {deleteConfirmId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-attendance-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-xl max-w-sm w-full border border-slate-200 shadow-xl overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div className="flex items-center gap-2 text-red-700">
                  <Trash2 className="w-4.5 h-4.5" />
                  <span id="delete-attendance-modal-title" className="font-extrabold text-slate-900 text-sm uppercase">Delete Attendance Record</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteConfirmId(null)}
                  className="text-slate-400 hover:text-slate-600 p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full hover:bg-slate-200/50 cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <p className="text-sm text-slate-600 leading-relaxed">
                  Are you sure you want to remove the check-in record for physician ID: <span className="font-mono font-bold text-[#063b30] bg-[#e6f2ee] px-2 py-0.5 rounded border border-[#cbdad5]">{deleteConfirmId}</span>?
                </p>
                
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setDeleteConfirmId(null)}
                    className="flex-1 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase border border-slate-200 transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={confirmDeleteCheckin}
                    disabled={isDeletingCheckin}
                    className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded text-xs uppercase transition-all shadow-sm cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {isDeletingCheckin ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Deleting...</span>
                      </>
                    ) : (
                      <span>Delete Record</span>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reset Today Confirmation Modal */}
      <AnimatePresence>
        {showResetConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="reset-today-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-xl max-w-sm w-full border border-slate-200 shadow-xl overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div className="flex items-center gap-2 text-amber-600">
                  <AlertCircle className="w-4.5 h-4.5" />
                  <span id="reset-today-modal-title" className="font-extrabold text-slate-900 text-sm uppercase">Reset Daily Roster</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowResetConfirm(false)}
                  className="text-slate-400 hover:text-slate-600 p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full hover:bg-slate-200/50 cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="bg-amber-50 text-amber-900 px-3.5 py-3 rounded-lg border border-amber-100 text-xs font-semibold leading-relaxed">
                  ⚠️ WARNING: This will permanently delete ALL active doctor check-ins for the day. This action cannot be undone.
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Are you absolutely sure you want to proceed and reset all active doctor entries?
                </p>
                
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowResetConfirm(false)}
                    className="flex-1 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase border border-slate-200 transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={confirmClearAllCheckins}
                    disabled={isClearingAllCheckins}
                    className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded text-xs uppercase transition-all shadow-sm cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {isClearingAllCheckins ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Resetting...</span>
                      </>
                    ) : (
                      <span>Yes, Reset All</span>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reset Weekly Confirmation Modal */}
      {/* Reset Monthly Confirmation Modal */}
      <AnimatePresence>
        {showMonthlyResetConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="reset-monthly-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-xl max-w-sm w-full border border-slate-200 shadow-xl overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div className="flex items-center gap-2 text-red-600">
                  <AlertCircle className="w-4.5 h-4.5" />
                  <span id="reset-monthly-modal-title" className="font-extrabold text-slate-900 text-sm uppercase">Reset Monthly Roster (30 Days)</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMonthlyResetConfirm(false)}
                  className="text-slate-400 hover:text-slate-600 p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full hover:bg-slate-200/50 cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="bg-red-50 text-red-900 px-3.5 py-3 rounded-lg border border-red-100 text-xs font-semibold leading-relaxed">
                  ⚠️ WARNING: This will permanently delete the 30-day cumulative monthly check-in sheet database. This action cannot be undone.
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Are you absolutely sure you want to proceed and clear the monthly check-ins database?
                </p>
                
                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setShowMonthlyResetConfirm(false)}
                    className="flex-1 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase border border-slate-200 transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={confirmClearMonthlyCheckins}
                    disabled={isClearingMonthlyCheckins}
                    className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded text-xs uppercase transition-all shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {isClearingMonthlyCheckins ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Resetting...</span>
                      </>
                    ) : (
                      <span>Yes, Reset Monthly</span>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Edit Checked In Doctor Phone Modal */}
      <AnimatePresence>
        {editingCheckedInDoctorId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-phone-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className="bg-white rounded-xl max-w-sm w-full border border-slate-200 shadow-xl overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div className="flex items-center gap-2 text-[#063b30]">
                  <Phone className="w-4.5 h-4.5" />
                  <span id="edit-phone-modal-title" className="font-extrabold text-slate-900 text-sm uppercase">Edit Doctor Phone Number</span>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingCheckedInDoctorId(null)}
                  className="text-slate-400 hover:text-slate-600 p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full hover:bg-slate-200/50 cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Update the mobile phone number for checked-in physician ID: <span className="font-mono font-bold text-[#063b30] bg-[#e6f2ee] px-2 py-0.5 rounded border border-[#cbdad5]">{editingCheckedInDoctorId}</span>.
                </p>

                <div className="space-y-1.5">
                  <label htmlFor="checkedin-phone-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Mobile Phone Number</label>
                  <input
                    id="checkedin-phone-input"
                    type="text"
                    placeholder="e.g. 01012345678"
                    value={editingCheckedInPhone}
                    onChange={(e) => setEditingCheckedInPhone(e.target.value)}
                    className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg focus:bg-white focus:border-[#063b30] outline-none text-slate-800 text-sm font-semibold transition-all"
                  />
                </div>
                
                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setEditingCheckedInDoctorId(null)}
                    className="flex-1 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase border border-slate-200 transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveCheckedInPhone}
                    disabled={isUpdatingCheckedInPhone}
                    className="flex-1 px-4 py-2.5 bg-[#063b30] hover:bg-[#042d24] text-white font-bold rounded text-xs uppercase transition-all shadow-sm flex items-center justify-center gap-1"
                  >
                    {isUpdatingCheckedInPhone ? "Saving..." : "Save Phone"}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Add / Edit Date Check-In Modal (Syncs Across All Sheets) */}
      <AnimatePresence>
        {isCheckinModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="checkin-edit-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="bg-white rounded-xl border border-[#cbdad5] shadow-2xl max-w-xl w-full overflow-hidden my-8"
            >
              {/* Modal Header */}
              <div className="bg-[#063b30] text-white px-6 py-4 flex items-center justify-between">
                <h3 id="checkin-edit-modal-title" className="font-extrabold text-base flex items-center gap-2">
                  {checkinModalMode === "add" ? (
                    <Plus className="w-5 h-5 text-emerald-400" />
                  ) : (
                    <Edit className="w-5 h-5 text-emerald-400" />
                  )}
                  <span>
                    {checkinModalMode === "add"
                      ? `Add Doctor to Sheet (${checkinFormData.date || "Selected Date"})`
                      : `Edit Checked-In Doctor (${checkinFormData.originalDate || checkinFormData.date})`}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => !isSavingCheckinModal && setIsCheckinModalOpen(false)}
                  className="text-slate-300 hover:text-white p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full hover:bg-white/10 transition-colors cursor-pointer"
                  aria-label="Close check-in editor dialog"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body */}
              <form onSubmit={handleSaveCheckinModal} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
                {/* Quick Lookup from Master Physician Database */}
                <div className="bg-[#e6f2ee]/70 border border-[#cbdad5] rounded-lg p-3.5 space-y-2">
                  <label htmlFor="checkin-modal-lookup-input" className="text-[11px] font-extrabold text-[#063b30] uppercase tracking-wider flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5" />
                    <span>Quick Auto-Fill from Master Physician Database (Optional)</span>
                  </label>
                  <div className="relative">
                    <input
                      id="checkin-modal-lookup-input"
                      type="text"
                      placeholder="Type doctor ID, English name, or Arabic name to auto-fill..."
                      value={checkinModalSearch}
                      onChange={(e) => setCheckinModalSearch(e.target.value)}
                      className="w-full px-3.5 py-2 bg-white border border-[#cbdad5] rounded-lg focus:border-[#063b30] outline-none text-slate-800 text-xs font-semibold transition-all"
                    />
                    {checkinModalSuggestions.length > 0 && (
                      <div className="mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100 z-20 relative">
                        {checkinModalSuggestions.map((doc, idx) => (
                          <button
                            key={`chk-modal-sug-${doc.id}-${idx}`}
                            type="button"
                            onClick={() => handleSelectDoctorForCheckinModal(doc)}
                            className="w-full px-3.5 py-2 text-left text-xs hover:bg-emerald-50/70 transition-colors flex items-center justify-between cursor-pointer"
                          >
                            <div className="truncate pr-2">
                              <span className="font-mono font-bold bg-slate-100 text-[#063b30] px-1.5 py-0.5 rounded border border-slate-200 text-[10px] mr-2">
                                {doc.id}
                              </span>
                              <span className="font-semibold text-slate-800">{doc.name}</span>
                              <span className="text-[10px] text-slate-500 ml-2">({doc.department})</span>
                            </div>
                            <span className="text-[#063b30] font-bold arabic-font text-right shrink-0" dir="rtl">
                              {doc.arabicName}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 1: Employee ID & Target Sheet Date */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-id-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Employee ID <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="checkin-modal-id-input"
                      type="text"
                      placeholder="e.g., 101"
                      value={checkinFormData.id}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, id: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-mono font-bold text-slate-900 focus:bg-white focus:border-[#063b30] outline-none transition-all"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-date-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Sheet Date (YYYY-MM-DD) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="checkin-modal-date-input"
                      type="date"
                      value={checkinFormData.date}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, date: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-bold text-slate-900 focus:bg-white focus:border-[#063b30] outline-none transition-all"
                      required
                    />
                  </div>
                </div>

                {/* Row 2: English Name & Arabic Name */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-name-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      English Full Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="checkin-modal-name-input"
                      type="text"
                      placeholder="e.g., Dr. Ahmed Hassan"
                      value={checkinFormData.doctorName}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, doctorName: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold text-slate-900 focus:bg-white focus:border-[#063b30] outline-none transition-all"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-arabic-name-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Arabic Full Name (الاسم بالعربي) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="checkin-modal-arabic-name-input"
                      type="text"
                      dir="rtl"
                      placeholder="أحمد حسن..."
                      value={checkinFormData.doctorArabicName}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, doctorArabicName: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-bold text-[#063b30] arabic-font focus:bg-white focus:border-[#063b30] outline-none transition-all"
                      required
                    />
                  </div>
                </div>

                {/* Row 3: Specialty & Phone Number */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-dept-select" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Clinical Specialty <span className="text-rose-500">*</span>
                    </label>
                    <select
                      id="checkin-modal-dept-select"
                      value={checkinFormData.department}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, department: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-bold text-[#063b30] focus:bg-white focus:border-[#063b30] outline-none transition-all cursor-pointer"
                    >
                      {checkinFormData.department &&
                        !SPECIALTY_OPTIONS.some((s) => s.value === checkinFormData.department) && (
                          <option value={checkinFormData.department}>
                            {checkinFormData.department}
                          </option>
                        )}
                      {SPECIALTY_OPTIONS.map((spec) => (
                        <option key={`chk-modal-spec-${spec.value}`} value={spec.value}>
                          {spec.labelEn} — {spec.labelAr}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="checkin-modal-phone-input" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Mobile Phone Number
                    </label>
                    <input
                      id="checkin-modal-phone-input"
                      type="text"
                      placeholder="e.g., 01012345678"
                      value={checkinFormData.mobileNumber}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, mobileNumber: e.target.value })}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold text-slate-900 focus:bg-white focus:border-[#063b30] outline-none transition-all"
                    />
                  </div>
                </div>

                {/* Row 4: Shifts Selector */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                    Assigned Duty Shifts <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {SHIFT_OPTIONS.map((sh) => {
                      const isSelected = checkinFormData.shifts.includes(sh.id);
                      const ShiftIcon = sh.icon;
                      return (
                        <button
                          key={`chk-modal-shift-${sh.id}`}
                          type="button"
                          onClick={() => handleToggleCheckinModalShift(sh.id)}
                          className={`p-2.5 rounded-lg border text-left transition-all flex items-center justify-between cursor-pointer ${
                            isSelected
                              ? "bg-[#063b30] text-white border-[#063b30] shadow-xs"
                              : "bg-slate-50 text-slate-700 border-[#cbdad5] hover:bg-slate-100"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <ShiftIcon className={`w-4 h-4 ${isSelected ? "text-emerald-300" : "text-[#063b30]"}`} />
                            <div>
                              <div className="text-xs font-bold">{sh.labelEn}</div>
                              <div className={`text-[10px] arabic-font ${isSelected ? "text-emerald-200" : "text-slate-500"}`}>
                                {sh.labelAr}
                              </div>
                            </div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 text-emerald-300 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 5: Master Profile Cascade Toggle */}
                <div className="pt-1">
                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer hover:bg-slate-100/70 transition-colors">
                    <input
                      id="checkin-modal-sync-master-checkbox"
                      type="checkbox"
                      checked={checkinFormData.syncMasterProfile}
                      onChange={(e) => setCheckinFormData({ ...checkinFormData, syncMasterProfile: e.target.checked })}
                      className="mt-0.5 w-4 h-4 accent-[#063b30] rounded cursor-pointer"
                    />
                    <div className="text-xs">
                      <span className="font-bold text-slate-800 block">
                        Sync Doctor Profile Across Master Database & All Historical/Future Sheets
                      </span>
                      <span className="text-slate-500 text-[11px] block mt-0.5">
                        When enabled, any updates to this doctor's Name, Arabic Name, Specialty, or Mobile Number will also update their permanent profile and reflect across all 30-day monthly sub-sheets.
                      </span>
                    </div>
                  </label>
                </div>

                {/* Modal Footer */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    disabled={isSavingCheckinModal}
                    onClick={() => setIsCheckinModalOpen(false)}
                    className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-100 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    id="checkin-modal-submit-btn"
                    type="submit"
                    disabled={isSavingCheckinModal}
                    className="px-5 py-2.5 rounded-lg bg-[#063b30] hover:bg-[#042d24] text-white font-bold text-xs shadow-md transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingCheckinModal ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Syncing All Sheets...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle className="w-4 h-4 text-emerald-300" />
                        <span>{checkinModalMode === "add" ? "Add Doctor & Sync Sheets" : "Save Changes & Sync Sheets"}</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Add / Edit Doctor Modal */}
      <AnimatePresence>
        {isDoctorModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="doctor-edit-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="bg-white rounded-xl border border-[#cbdad5] shadow-2xl max-w-lg w-full overflow-hidden"
            >
              {/* Modal Header */}
              <div className="bg-[#063b30] text-white px-6 py-4 flex items-center justify-between">
                <h3 id="doctor-edit-modal-title" className="font-extrabold text-base flex items-center gap-2">
                  <UserPlus className="w-5 h-5 text-emerald-400" />
                  <span>{doctorModalMode === "add" ? "Add New Physician to Database" : "Edit Saved Physician"}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsDoctorModalOpen(false)}
                  className="text-white/70 hover:text-white p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded transition-colors cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body Form */}
              <form onSubmit={handleSaveDoctor} className="p-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* ID */}
                  <div className="space-y-1">
                    <label htmlFor="doctor-form-id" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Employee ID / Code *
                    </label>
                    <input
                      id="doctor-form-id"
                      type="text"
                      required
                      placeholder="e.g. 1498"
                      value={doctorFormData.id}
                      onChange={(e) => setDoctorFormData({ ...doctorFormData, id: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-mono font-bold focus:bg-white focus:border-[#063b30] outline-none"
                    />
                  </div>

                  {/* Phone */}
                  <div className="space-y-1">
                    <label htmlFor="doctor-form-phone" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                      Phone Number (رقم الهاتف)
                    </label>
                    <input
                      id="doctor-form-phone"
                      type="text"
                      placeholder="e.g. 01012345678"
                      value={doctorFormData.mobileNumber}
                      onChange={(e) => setDoctorFormData({ ...doctorFormData, mobileNumber: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold focus:bg-white focus:border-[#063b30] outline-none"
                    />
                  </div>
                </div>

                {/* English Name */}
                <div className="space-y-1">
                  <label htmlFor="doctor-form-name" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                    English Name *
                  </label>
                  <input
                    id="doctor-form-name"
                    type="text"
                    required
                    placeholder="e.g. Dr. John Doe"
                    value={doctorFormData.name}
                    onChange={(e) => setDoctorFormData({ ...doctorFormData, name: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold focus:bg-white focus:border-[#063b30] outline-none"
                  />
                </div>

                {/* Arabic Name */}
                <div className="space-y-1">
                  <label htmlFor="doctor-form-arabic-name" className="text-xs font-bold text-slate-700 uppercase tracking-wider block text-right" dir="rtl">
                    الاسم باللغة العربية
                  </label>
                  <input
                    id="doctor-form-arabic-name"
                    type="text"
                    dir="rtl"
                    placeholder="مثال: د. جون دو"
                    value={doctorFormData.arabicName}
                    onChange={(e) => setDoctorFormData({ ...doctorFormData, arabicName: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold arabic-font focus:bg-white focus:border-[#063b30] outline-none"
                  />
                </div>

                {/* Department */}
                <div className="space-y-1">
                  <label htmlFor="doctor-form-dept" className="text-xs font-bold text-slate-700 uppercase tracking-wider block">
                    Specialty / Department
                  </label>
                  <input
                    id="doctor-form-dept"
                    type="text"
                    list="dept-options-list"
                    placeholder="Select or type department..."
                    value={doctorFormData.department}
                    onChange={(e) => setDoctorFormData({ ...doctorFormData, department: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-[#cbdad5] rounded-lg text-sm font-semibold focus:bg-white focus:border-[#063b30] outline-none"
                  />
                  <datalist id="dept-options-list">
                    {COMMON_DEPARTMENTS.map((d, idx) => (
                      <option key={`dl-${d}-${idx}`} value={d} />
                    ))}
                  </datalist>
                </div>

                {doctorSaveMsg && (
                  <p className={`text-xs font-bold p-2.5 rounded border ${
                    doctorSaveMsg.includes("successfully") 
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-rose-50 text-rose-800 border-rose-200"
                  }`}>
                    {doctorSaveMsg}
                  </p>
                )}

                {/* Modal Footer Buttons */}
                <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsDoctorModalOpen(false)}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-lg uppercase border border-slate-200 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingDoctor}
                    className="px-5 py-2 bg-[#063b30] hover:bg-[#042d24] text-white font-bold text-xs rounded-lg uppercase transition-colors disabled:opacity-50 flex items-center gap-1.5 shadow-sm"
                  >
                    {isSavingDoctor ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle className="w-3.5 h-3.5" />
                        <span>Save Physician</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteModalState.isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-physicians-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="bg-white rounded-xl border border-rose-200 shadow-2xl max-w-md w-full overflow-hidden"
            >
              {/* Header */}
              <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
                <h3 id="delete-physicians-modal-title" className="font-extrabold text-base flex items-center gap-2">
                  <Trash2 className="w-5 h-5 text-rose-200" />
                  <span>
                    {deleteModalState.type === "single"
                      ? "Delete Physician"
                      : `Delete ${selectedDbDoctorIds.length} Physicians`}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => setDeleteModalState({ ...deleteModalState, isOpen: false })}
                  disabled={isDeletingDoctor}
                  className="text-white/70 hover:text-white p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded transition-colors cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Body */}
              <div className="p-6 space-y-4">
                <div className="text-slate-700 text-sm leading-relaxed">
                  {deleteModalState.type === "single" ? (
                    <p>
                      Are you sure you want to permanently remove physician{" "}
                      {deleteModalState.nameToDelete && (
                        <strong className="text-slate-900 font-bold">
                          "{deleteModalState.nameToDelete}"{" "}
                        </strong>
                      )}
                      (ID:{" "}
                      <strong className="font-mono text-rose-700 font-bold bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                        "{deleteModalState.idToDelete}"
                      </strong>
                      ) from the persistent database?
                    </p>
                  ) : (
                    <p>
                      Are you sure you want to permanently remove{" "}
                      <strong className="text-rose-700 font-bold">
                        {selectedDbDoctorIds.length} selected physician(s)
                      </strong>{" "}
                      from the persistent database?
                    </p>
                  )}
                  <p className="text-xs text-slate-500 mt-2">
                    This action cannot be undone. All future search and directory results will be updated.
                  </p>
                </div>

                {deleteModalState.errorMsg && (
                  <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold p-3 rounded-lg flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{deleteModalState.errorMsg}</span>
                  </div>
                )}

                {/* Footer Buttons */}
                <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setDeleteModalState({ ...deleteModalState, isOpen: false })}
                    disabled={isDeletingDoctor}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmDelete}
                    disabled={isDeletingDoctor}
                    className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded text-xs uppercase transition-all shadow-sm flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isDeletingDoctor ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Deleting...</span>
                      </>
                    ) : (
                      <>
                        <Trash2 className="w-4 h-4" />
                        <span>
                          {deleteModalState.type === "single"
                            ? "Delete Physician"
                            : `Delete Selected (${selectedDbDoctorIds.length})`}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Universal Action Confirmation Modal */}
      <AnimatePresence>
        {confirmModalState.isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="universal-confirm-modal-title"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="bg-white rounded-xl border border-amber-200 shadow-2xl max-w-md w-full overflow-hidden"
            >
              <div className="bg-[#063b30] text-white px-6 py-4 flex items-center justify-between">
                <h3 id="universal-confirm-modal-title" className="font-extrabold text-base flex items-center gap-2">
                  <AlertCircle className="w-5 h-5 text-amber-300" />
                  <span>{confirmModalState.title}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setConfirmModalState({ ...confirmModalState, isOpen: false })}
                  disabled={isConfirmingAction || isDeletingDoctor}
                  className="text-white/70 hover:text-white p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded transition-colors cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-5">
                <p className="text-slate-700 text-sm leading-relaxed font-medium">
                  {confirmModalState.message}
                </p>

                <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setConfirmModalState({ ...confirmModalState, isOpen: false })}
                    disabled={isConfirmingAction || isDeletingDoctor}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded text-xs uppercase transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setIsConfirmingAction(true);
                      try {
                        await confirmModalState.action();
                      } finally {
                        setIsConfirmingAction(false);
                        setConfirmModalState({ ...confirmModalState, isOpen: false });
                      }
                    }}
                    disabled={isConfirmingAction || isDeletingDoctor}
                    className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded text-xs uppercase transition-all shadow-sm flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isConfirmingAction || isDeletingDoctor ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Processing...</span>
                      </>
                    ) : (
                      <span>{confirmModalState.confirmBtnText || "Confirm"}</span>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Global Quick-Jump Command Palette (Cmd+K / Ctrl+K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        adminRole={adminRole}
        doctors={fullDoctorList}
        onNavigateTab={(tab) => {
          setIsAdminMode(true);
          setAdminTab(tab);
          if (tab === "database" || tab === "duplicates") fetchFullDoctorsDatabase(true);
          if (tab === "calls") fetchDoctorCalls();
          if (tab === "prayer") fetchPrayerStatus();
        }}
        onSwitchToCheckin={() => setIsAdminMode(false)}
        onOpenAddCheckin={() => {
          setIsAdminMode(true);
          setAdminTab("roster");
          handleOpenAddCheckinModal();
        }}
        onOpenCustomCall={() => {
          setIsAdminMode(true);
          setAdminTab("calls");
          const dutyDate = getHospitalDutyDateClient();
          setCustomCallForm((prev) => ({ ...prev, date: dutyDate }));
          setShowCustomCallModal(true);
          setCustomCallSuccess(null);
          fetchCustomCallPreview({ date: dutyDate });
        }}
        onDownloadDailyXls={() => downloadCSVReport()}
        onSelectDoctor={(doc) => {
          setIsAdminMode(true);
          setAdminTab("database");
          handleOpenEditDoctor(doc);
        }}
      />

      {/* Footer Bar */}
      <footer className="bg-white border-t border-[#E3E6EA] py-3 px-4 sm:px-6 text-[12px] text-[#4B5563] font-normal">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <p>© 2026 Elite Hospital · Doctors Registry</p>
        </div>
      </footer>

    </div>
  );
}
