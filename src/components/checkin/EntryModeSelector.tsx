import React from "react";
import { motion } from "motion/react";
import { Stethoscope, CalendarDays, ArrowRight } from "lucide-react";
import { buildRollingWeekDates } from "../../utils/timezone.ts";

interface EntryModeSelectorProps {
  activeSheetDate: string;
  todayCheckinsCount: number;
  isLoadingCount?: boolean;
  onSelectMode: (mode: "daily" | "weekly") => void;
}

export function EntryModeSelector({
  activeSheetDate,
  todayCheckinsCount,
  isLoadingCount = false,
  onSelectMode,
}: EntryModeSelectorProps) {
  const weekDays = buildRollingWeekDates(activeSheetDate, 0, 7, activeSheetDate);
  const firstDay = weekDays[0];
  const lastDay = weekDays[weekDays.length - 1];

  return (
    <motion.div
      key="entry-mode-selector"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
      className="max-w-3xl mx-auto w-full"
    >
      <div className="bg-white rounded-[8px] border border-[#E3E6EA] p-5 sm:p-6">
        {/* Header */}
        <div className="pb-4 mb-5 border-b border-[#E3E6EA]">
          <h2 className="text-xl font-semibold text-[#111827]" style={{ textWrap: "balance" }}>
            Doctors Check-In
          </h2>
          <p className="text-[13px] text-[#4B5563] mt-1 arabic-font" dir="rtl" lang="ar">
            اختر نوع التسجيل
          </p>
        </div>

        {/* Two Entry Mode Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Card 1: Daily Doctor */}
          <button
            id="entry-mode-daily-btn"
            type="button"
            onClick={() => onSelectMode("daily")}
            className="group flex flex-col justify-between text-left p-5 rounded-[6px] border border-[#E3E6EA] bg-white hover:border-[#063b30] focus-visible:ring-2 focus-visible:ring-[#063b30] tactile-press cursor-pointer min-h-[200px]"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-2 mb-3">
                <Stethoscope className="w-5 h-5 text-[#111827] shrink-0" />
                <span className="text-[13px] font-normal text-[#4B5563] font-mono tabular-nums">
                  {firstDay ? `${firstDay.englishShort} ${firstDay.formattedShort}` : "Today"}
                </span>
              </div>

              <h3 className="text-[17px] font-semibold text-[#111827]">
                Daily Doctor
              </h3>
              <p className="text-[14px] font-normal text-[#4B5563] arabic-font mt-0.5" dir="rtl" lang="ar">
                تسجيل طبيب يومي
              </p>
              <p className="text-[13px] text-[#4B5563] font-normal mt-2.5 leading-relaxed">
                Check in a doctor for today&apos;s shifts.
              </p>
            </div>

            <div className="w-full mt-5 pt-3.5 border-t border-[#E3E6EA] flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[13px] font-normal text-[#4B5563] font-mono tabular-nums whitespace-nowrap">
                {isLoadingCount ? "— on duty today" : `${todayCheckinsCount} on duty today`}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#063b30] whitespace-nowrap">
                <span>Check In</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </span>
            </div>
          </button>

          {/* Card 2: Weekly Doctors */}
          <button
            id="entry-mode-weekly-btn"
            type="button"
            onClick={() => onSelectMode("weekly")}
            className="group flex flex-col justify-between text-left p-5 rounded-[6px] border border-[#E3E6EA] bg-white hover:border-[#063b30] focus-visible:ring-2 focus-visible:ring-[#063b30] tactile-press cursor-pointer min-h-[200px]"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-2 mb-3">
                <CalendarDays className="w-5 h-5 text-[#111827] shrink-0" />
                <span className="text-[13px] font-normal text-[#4B5563] font-mono tabular-nums">
                  {firstDay && lastDay
                    ? `${firstDay.formattedShort} – ${lastDay.formattedShort}`
                    : "Next 7 days"}
                </span>
              </div>

              <h3 className="text-[17px] font-semibold text-[#111827]">
                Weekly Doctors
              </h3>
              <p className="text-[14px] font-normal text-[#4B5563] arabic-font mt-0.5" dir="rtl" lang="ar">
                جدول أطباء أسبوعي
              </p>
              <p className="text-[13px] text-[#4B5563] font-normal mt-2.5 leading-relaxed">
                Enter shifts for the coming week.
              </p>
            </div>

            <div className="w-full mt-5 pt-3.5 border-t border-[#E3E6EA] flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[13px] font-normal text-[#4B5563] whitespace-nowrap">
                Multiple doctors · 7 days
              </span>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#063b30] whitespace-nowrap">
                <span>Open Schedule</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </span>
            </div>
          </button>
        </div>
      </div>
    </motion.div>
  );
}
