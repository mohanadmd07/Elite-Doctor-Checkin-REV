import fs from "fs";
import path from "path";
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from "@napi-rs/canvas";

export interface DailySheetCheckInRow {
  id: string;
  timestampDisplay: string;
  doctorArabicName: string;
  department: string;
  shiftsDisplay: string;
  mobileNumber: string;
}

export interface DailySheetImageInput {
  isoDate: string;
  arabicWeekday: string;
  englishWeekday: string;
  formattedDate: string;
  fullTitle: string;
  grouped: Record<string, DailySheetCheckInRow[]>;
  totalCheckins: number;
  departmentsCount: number;
  /** Optional pre-rendered retina header PNG (base64 or data URL) from client */
  headerBase64?: string;
  /** Optional bundled header_bg.png base64 */
  headerBgBase64?: string;
  /** Optional bundled elite_logo.png base64 */
  eliteLogoBase64?: string;
  /** JPEG quality (1-100), defaults to 90 */
  quality?: number;
}

export interface DailySheetImageResult {
  buffer: Buffer;
  fileName: string;
  width: number;
  height: number;
  mimeType: "image/jpeg";
}

let fontsRegistered = false;

function resolveFontFile(fileName: string): string | null {
  const candidates = [
    path.join(process.cwd(), "public", "fonts", fileName),
    path.join(process.cwd(), "dist", "fonts", fileName),
    path.join(process.cwd(), "assets", "fonts", fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function ensureRosterFontsRegistered(): void {
  if (fontsRegistered) return;
  fontsRegistered = true;

  const fontFiles: Array<{ file: string; family: string }> = [
    { file: "Tajawal-Regular.ttf", family: "Tajawal" },
    { file: "Tajawal-Bold.ttf", family: "Tajawal" },
    { file: "Inter-Variable.ttf", family: "Inter" },
  ];

  for (const { file, family } of fontFiles) {
    const fullPath = resolveFontFile(file);
    if (fullPath) {
      try {
        GlobalFonts.registerFromPath(fullPath, family);
      } catch (err) {
        console.warn(`[dailySheetImageGenerator] Failed to register font ${file}:`, err);
      }
    }
  }
}

function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fitTextWithEllipsis(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(trimmed + ellipsis).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed + ellipsis;
}

function drawCellText(
  ctx: SKRSContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  options: {
    fontWeight?: "normal" | "bold";
    fontSize?: number;
    minFontSize?: number;
    color?: string;
    preferArabic?: boolean;
  } = {}
): void {
  const weight = options.fontWeight || "bold";
  const baseSize = options.fontSize || 16;
  const minSize = options.minFontSize || 13;
  const color = options.color || "#063b30";
  const isAr = options.preferArabic ?? hasArabic(text);
  const family = isAr ? "Tajawal, Inter, sans-serif" : "Inter, Tajawal, sans-serif";
  const maxWidth = Math.max(20, w - 18);

  ctx.save();
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = isAr ? "rtl" : "ltr";

  let size = baseSize;
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = `${weight} ${size}px ${family}`;
  }

  const finalText = fitTextWithEllipsis(ctx, text, maxWidth);
  ctx.fillText(finalText, x + w / 2, y + h / 2);
  ctx.restore();
}

async function loadBase64Image(raw?: string) {
  if (!raw) return null;
  try {
    const clean = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
    const buf = Buffer.from(clean, "base64");
    return await loadImage(buf);
  } catch (err) {
    console.warn("[dailySheetImageGenerator] Failed to decode base64 image:", err);
    return null;
  }
}

async function drawBrandedHeader(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  input: DailySheetImageInput
): Promise<void> {
  // If client explicitly synced a retina pre-rendered header PNG, draw it directly
  if (input.headerBase64) {
    const clientHeader = await loadBase64Image(input.headerBase64);
    if (clientHeader) {
      ctx.save();
      drawRoundedRect(ctx, x, y, w, h, 10);
      ctx.clip();
      ctx.drawImage(clientHeader, x, y, w, h);
      ctx.restore();
      return;
    }
  }

  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 10);
  ctx.clip();

  // Background image (header_bg.png) with cover scaling, fallback to deep forest green
  const bgImg = await loadBase64Image(input.headerBgBase64);
  if (bgImg) {
    const imgRatio = bgImg.width / bgImg.height;
    const boxRatio = w / h;
    let drawW = w;
    let drawH = h;
    let drawX = x;
    let drawY = y;
    if (imgRatio > boxRatio) {
      drawW = h * imgRatio;
      drawX = x - (drawW - w) / 2;
    } else {
      drawH = w / imgRatio;
      drawY = y - (drawH - h) / 2;
    }
    ctx.drawImage(bgImg, drawX, drawY, drawW, drawH);
  } else {
    ctx.fillStyle = "#063b30";
    ctx.fillRect(x, y, w, h);
  }

  // Deep forest gradient overlay matching sheet-header.svg
  const grad = ctx.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, "rgba(2, 28, 23, 0.92)");
  grad.addColorStop(0.25, "rgba(6, 59, 48, 0.82)");
  grad.addColorStop(0.65, "rgba(10, 77, 63, 0.76)");
  grad.addColorStop(1, "rgba(6, 59, 48, 0.90)");
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // Top & bottom emerald accent bars
  ctx.fillStyle = "#10b981";
  ctx.fillRect(x, y, w, 4);
  ctx.fillStyle = "#0f766e";
  ctx.fillRect(x, y + h - 3, w, 3);

  // Subtle ECG pulse line
  ctx.save();
  ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
  ctx.lineWidth = 2;
  const ecgY = y + h - 30;
  ctx.beginPath();
  ctx.moveTo(x, ecgY);
  ctx.lineTo(x + 210, ecgY);
  ctx.lineTo(x + 228, ecgY - 18);
  ctx.lineTo(x + 240, ecgY + 16);
  ctx.lineTo(x + 252, ecgY - 24);
  ctx.lineTo(x + 264, ecgY + 6);
  ctx.lineTo(x + 276, ecgY);
  ctx.lineTo(x + w - 310, ecgY);
  ctx.lineTo(x + w - 292, ecgY - 22);
  ctx.lineTo(x + w - 280, ecgY + 12);
  ctx.lineTo(x + w - 268, ecgY - 14);
  ctx.lineTo(x + w - 256, ecgY);
  ctx.lineTo(x + w, ecgY);
  ctx.stroke();
  ctx.restore();

  // Left Brand Badge
  const badgeMargin = 34;
  const badgeY = y + Math.round((h - 118) / 2);
  const leftBadgeW = 260;
  const badgeH = 118;
  drawRoundedRect(ctx, x + badgeMargin, badgeY, leftBadgeW, badgeH, 12);
  ctx.fillStyle = "rgba(2, 28, 23, 0.78)";
  ctx.fill();
  ctx.strokeStyle = "rgba(16, 185, 129, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = "ltr";
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 26px Inter, sans-serif";
  ctx.fillText("E L I T E", x + badgeMargin + leftBadgeW / 2, badgeY + 36);

  ctx.fillStyle = "#34d399";
  ctx.font = "bold 12px Inter, sans-serif";
  ctx.fillText("HOSPITAL SYSTEM", x + badgeMargin + leftBadgeW / 2, badgeY + 62);

  ctx.strokeStyle = "rgba(16, 185, 129, 0.4)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + badgeMargin + 32, badgeY + 78);
  ctx.lineTo(x + badgeMargin + leftBadgeW - 32, badgeY + 78);
  ctx.stroke();

  ctx.fillStyle = "#a7f3d0";
  ctx.font = "bold 12px Inter, sans-serif";
  ctx.fillText("PHYSICIAN ROSTER", x + badgeMargin + leftBadgeW / 2, badgeY + 98);

  // Right Emblem Badge
  const rightBadgeW = 118;
  const rightBadgeX = x + w - badgeMargin - rightBadgeW;
  drawRoundedRect(ctx, rightBadgeX, badgeY, rightBadgeW, badgeH, 12);
  ctx.fillStyle = "rgba(2, 28, 23, 0.78)";
  ctx.fill();
  ctx.strokeStyle = "rgba(16, 185, 129, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const logoImg = await loadBase64Image(input.eliteLogoBase64);
  if (logoImg) {
    const logoPad = 14;
    ctx.drawImage(
      logoImg,
      rightBadgeX + logoPad,
      badgeY + logoPad,
      rightBadgeW - logoPad * 2,
      badgeH - logoPad * 2
    );
  }

  // Center Arabic Title & English Subtitle
  const centerX = Math.round((x + badgeMargin + leftBadgeW + rightBadgeX) / 2);
  const centerMaxW = rightBadgeX - (x + badgeMargin + leftBadgeW) - 40;

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = "rtl";
  ctx.fillStyle = "#ffffff";
  let titleSize = 32;
  ctx.font = `bold ${titleSize}px Tajawal, Inter, sans-serif`;
  while (titleSize > 20 && ctx.measureText(input.fullTitle).width > centerMaxW) {
    titleSize -= 1;
    ctx.font = `bold ${titleSize}px Tajawal, Inter, sans-serif`;
  }
  ctx.fillText(input.fullTitle, centerX, y + h * 0.42);
  ctx.restore();

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = "ltr";
  ctx.fillStyle = "#6ee7b7";
  ctx.font = "bold 18px Inter, Tajawal, sans-serif";
  const subTitle = `Attending Physicians • ${input.englishWeekday}, ${input.formattedDate}`;
  ctx.fillText(subTitle, centerX, y + h * 0.68);
  ctx.restore();

  ctx.restore();
}

export async function buildDailySheetJpeg(
  input: DailySheetImageInput
): Promise<DailySheetImageResult> {
  ensureRosterFontsRegistered();

  const canvasWidth = 1600;
  const padX = 28;
  const padTop = 24;
  const padBottom = 24;
  const tableWidth = canvasWidth - padX * 2; // 1544px

  const headerBannerHeight = 190;
  const bannerGap = 14;
  const tableHeaderHeight = 52;
  const deptRowHeight = 44;
  const dataRowHeight = 42;
  const emptyRowHeight = 76;
  const footerHeight = 44;

  // Match exact Excel column weights: [18, 22, 35, 25, 22, 22] => sum 144
  const colWeights = [18, 22, 35, 25, 22, 22];
  const weightSum = colWeights.reduce((a, b) => a + b, 0);
  const colWidths = colWeights.map((w, idx) => {
    if (idx === colWeights.length - 1) {
      const used = colWeights
        .slice(0, -1)
        .reduce((acc, cw) => acc + Math.round((cw / weightSum) * tableWidth), 0);
      return tableWidth - used;
    }
    return Math.round((w / weightSum) * tableWidth);
  });

  const colXs: number[] = [];
  let runningX = padX;
  for (const cw of colWidths) {
    colXs.push(runningX);
    runningX += cw;
  }

  const departments = Object.keys(input.grouped);
  const totalDataRows = departments.reduce((sum, dept) => sum + input.grouped[dept].length, 0);
  const bodyHeight =
    totalDataRows === 0
      ? emptyRowHeight
      : departments.length * deptRowHeight + totalDataRows * dataRowHeight;

  const canvasHeight =
    padTop +
    headerBannerHeight +
    bannerGap +
    tableHeaderHeight +
    bodyHeight +
    footerHeight +
    padBottom;

  const canvas = createCanvas(canvasWidth, canvasHeight);
  const ctx = canvas.getContext("2d");

  // White page background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // 1. Header Banner
  await drawBrandedHeader(ctx, padX, padTop, tableWidth, headerBannerHeight, input);

  // 2. Column Headers Row (matches Excel Row 7)
  let currentY = padTop + headerBannerHeight + bannerGap;
  const headers = ["ID", "Timestamp", "Arabic name", "Speciality", "shift", "Phone Number"];

  for (let i = 0; i < headers.length; i++) {
    ctx.fillStyle = "#6ee7b7";
    ctx.fillRect(colXs[i], currentY, colWidths[i], tableHeaderHeight);
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(colXs[i], currentY, colWidths[i], tableHeaderHeight);

    drawCellText(ctx, headers[i], colXs[i], currentY, colWidths[i], tableHeaderHeight, {
      fontWeight: "bold",
      fontSize: 17,
      minFontSize: 14,
      color: "#063b30",
      preferArabic: false,
    });
  }
  currentY += tableHeaderHeight;

  // 3. Body Rows (grouped by specialty, or empty state)
  if (totalDataRows === 0) {
    ctx.fillStyle = "#f0fdf9";
    ctx.fillRect(padX, currentY, tableWidth, emptyRowHeight);
    ctx.strokeStyle = "#cbdad5";
    ctx.lineWidth = 1;
    ctx.strokeRect(padX, currentY, tableWidth, emptyRowHeight);

    drawCellText(
      ctx,
      "لا يوجد أطباء مسجلين حتى الآن اليوم  •  0 check-ins logged so far today",
      padX,
      currentY,
      tableWidth,
      emptyRowHeight,
      {
        fontWeight: "bold",
        fontSize: 18,
        minFontSize: 14,
        color: "#084c3e",
        preferArabic: true,
      }
    );
    currentY += emptyRowHeight;
  } else {
    for (const dept of departments) {
      // Specialty separator banner
      ctx.fillStyle = "#a7f3d0";
      ctx.fillRect(padX, currentY, tableWidth, deptRowHeight);
      ctx.strokeStyle = "#6ee7b7";
      ctx.lineWidth = 1;
      ctx.strokeRect(padX, currentY, tableWidth, deptRowHeight);

      drawCellText(ctx, `■ ${dept} ■`, padX, currentY, tableWidth, deptRowHeight, {
        fontWeight: "bold",
        fontSize: 17,
        minFontSize: 14,
        color: "#063b30",
      });
      currentY += deptRowHeight;

      const rows = input.grouped[dept];
      rows.forEach((row, idx) => {
        const isEven = idx % 2 === 0;
        const rowBg = isEven ? "#ffffff" : "#f0fdf9";
        const values = [
          row.id,
          row.timestampDisplay,
          row.doctorArabicName,
          row.department,
          row.shiftsDisplay,
          row.mobileNumber || "N/A",
        ];

        for (let colIdx = 0; colIdx < values.length; colIdx++) {
          ctx.fillStyle = rowBg;
          ctx.fillRect(colXs[colIdx], currentY, colWidths[colIdx], dataRowHeight);
          ctx.strokeStyle = "#cbdad5";
          ctx.lineWidth = 1;
          ctx.strokeRect(colXs[colIdx], currentY, colWidths[colIdx], dataRowHeight);

          drawCellText(
            ctx,
            values[colIdx],
            colXs[colIdx],
            currentY,
            colWidths[colIdx],
            dataRowHeight,
            {
              // Matches Excel: col 2 (Timestamp) is regular weight, others bold
              fontWeight: colIdx === 1 ? "normal" : "bold",
              fontSize: colIdx === 2 ? 17 : 15,
              minFontSize: 12,
              color: "#063b30",
            }
          );
        }
        currentY += dataRowHeight;
      });
    }
  }

  // 4. Subtle Footer Strip
  ctx.fillStyle = "#e6f2ee";
  ctx.fillRect(padX, currentY, tableWidth, footerHeight);
  ctx.strokeStyle = "#cbdad5";
  ctx.lineWidth = 1;
  ctx.strokeRect(padX, currentY, tableWidth, footerHeight);

  const footerText = `Total Physicians: ${input.totalCheckins}   •   Specialties: ${input.departmentsCount}   •   Elite Hospital Roster System`;
  drawCellText(ctx, footerText, padX, currentY, tableWidth, footerHeight, {
    fontWeight: "bold",
    fontSize: 14,
    minFontSize: 12,
    color: "#084c3e",
    preferArabic: false,
  });

  const quality = input.quality ?? 90;
  const buffer = await canvas.encode("jpeg", quality);

  return {
    buffer,
    fileName: `Physician_Checkins_${input.isoDate}.jpg`,
    width: canvasWidth,
    height: canvasHeight,
    mimeType: "image/jpeg",
  };
}
