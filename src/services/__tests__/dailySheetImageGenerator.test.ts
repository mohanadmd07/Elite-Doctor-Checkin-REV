import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { buildDailySheetJpeg, type DailySheetImageInput } from "../dailySheetImageGenerator";

function readBase64Asset(relPath: string): string | undefined {
  const full = path.join(process.cwd(), relPath);
  if (!fs.existsSync(full)) return undefined;
  return fs.readFileSync(full).toString("base64");
}

describe("dailySheetImageGenerator", () => {
  const headerBgBase64 = readBase64Asset("public/header_bg.png");
  const eliteLogoBase64 = readBase64Asset("public/elite_logo.png");

  it("generates a valid JPEG buffer for a populated roster with Arabic names and multiple specialties", async () => {
    const input: DailySheetImageInput = {
      isoDate: "2026-12-14",
      arabicWeekday: "الإثنين",
      englishWeekday: "Monday",
      formattedDate: "14/12/2026",
      fullTitle: "الأطباء المتواجدين عن يوم الإثنين 14/12/2026",
      grouped: {
        Cardiology: [
          {
            id: "EMP-101",
            timestampDisplay: "08:05 AM",
            doctorArabicName: "د. أحمد محمد عبد الرحمن",
            department: "Cardiology",
            shiftsDisplay: "Morning + Night",
            mobileNumber: "01012345678",
          },
          {
            id: "EMP-102",
            timestampDisplay: "08:12 AM",
            doctorArabicName: "د. سارة محمود حسن الشريف",
            department: "Cardiology",
            shiftsDisplay: "Morning",
            mobileNumber: "01198765432",
          },
        ],
        "Internal Medicine": [
          {
            id: "EMP-205",
            timestampDisplay: "08:20 AM",
            doctorArabicName: "أ.د. خالد إبراهيم السيد المنشاوي",
            department: "Internal Medicine",
            shiftsDisplay: "Morning + Afternoon",
            mobileNumber: "01234567890",
          },
        ],
      },
      totalCheckins: 3,
      departmentsCount: 2,
      headerBgBase64,
      eliteLogoBase64,
    };

    const result = await buildDailySheetJpeg(input);

    expect(result.mimeType).toBe("image/jpeg");
    expect(result.fileName).toBe("Physician_Checkins_2026-12-14.jpg");
    expect(result.width).toBe(1600);
    expect(result.height).toBeGreaterThan(400);
    expect(result.buffer).toBeInstanceOf(Buffer);
    expect(result.buffer.length).toBeGreaterThan(15_000);
    // JPEG magic bytes: FF D8 FF
    expect(result.buffer[0]).toBe(0xff);
    expect(result.buffer[1]).toBe(0xd8);
    expect(result.buffer[2]).toBe(0xff);
  });

  it("generates a valid JPEG with empty-state row when totalCheckins is 0", async () => {
    const emptyResult = await buildDailySheetJpeg({
      isoDate: "2026-12-14",
      arabicWeekday: "الإثنين",
      englishWeekday: "Monday",
      formattedDate: "14/12/2026",
      fullTitle: "الأطباء المتواجدين عن يوم الإثنين 14/12/2026",
      grouped: {},
      totalCheckins: 0,
      departmentsCount: 0,
      headerBgBase64,
      eliteLogoBase64,
    });

    expect(emptyResult.mimeType).toBe("image/jpeg");
    expect(emptyResult.buffer[0]).toBe(0xff);
    expect(emptyResult.buffer[1]).toBe(0xd8);
    expect(emptyResult.buffer[2]).toBe(0xff);
    expect(emptyResult.height).toBeGreaterThan(300);
  });

  it("scales height dynamically for larger rosters and handles very long Arabic names gracefully", async () => {
    const manyRows = Array.from({ length: 12 }, (_, i) => ({
      id: `EMP-${300 + i}`,
      timestampDisplay: "08:00 AM",
      doctorArabicName: `أ.د. محمد عبد الله إبراهيم عبد الرحمن الحسيني السكندري رقم ${i + 1}`,
      department: "Orthopedic & Spine Surgery",
      shiftsDisplay: "Morning (09:00-15:00) + Evening (15:00-21:00)",
      mobileNumber: "01000000000",
    }));

    const tallResult = await buildDailySheetJpeg({
      isoDate: "2026-12-14",
      arabicWeekday: "الإثنين",
      englishWeekday: "Monday",
      formattedDate: "14/12/2026",
      fullTitle: "الأطباء المتواجدين عن يوم الإثنين 14/12/2026",
      grouped: { "Orthopedic & Spine Surgery": manyRows },
      totalCheckins: manyRows.length,
      departmentsCount: 1,
      headerBgBase64,
      eliteLogoBase64,
    });

    expect(tallResult.width).toBe(1600);
    expect(tallResult.height).toBeGreaterThan(800);
    expect(tallResult.buffer[0]).toBe(0xff);
    expect(tallResult.buffer[1]).toBe(0xd8);
    expect(tallResult.buffer[2]).toBe(0xff);
  });
});
