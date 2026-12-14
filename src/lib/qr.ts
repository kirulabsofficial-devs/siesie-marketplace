import QRCode from "qrcode";

/** Renders a crisp, scannable QR code as a standalone SVG string. */
export async function generateQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    color: {
      dark: "#17201C",
      light: "#FFFFFF",
    },
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Generates a print- and WhatsApp-ready PNG card containing the worker's
 * personal Siesie storefront QR code and downloads it to the device.
 */
export async function downloadStorefrontQrCard(options: {
  url: string;
  workerName: string;
  serviceLabel: string;
  baseArea: string;
}): Promise<void> {
  const width = 900;
  const height = 1160;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Unable to prepare QR image.");

  // Warm paper background
  ctx.fillStyle = "#FAF8F3";
  ctx.fillRect(0, 0, width, height);

  // Outer card frame
  drawRoundedRect(ctx, 40, 40, width - 80, height - 80, 36);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "#E4DDD2";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Top forest green band
  ctx.save();
  drawRoundedRect(ctx, 40, 40, width - 80, 148, 36);
  ctx.clip();
  ctx.fillStyle = "#174534";
  ctx.fillRect(40, 40, width - 80, 148);
  ctx.restore();
  // Square off bottom corners of top band
  ctx.fillStyle = "#174534";
  ctx.fillRect(40, 140, width - 80, 48);

  // Header brand text
  ctx.fillStyle = "#FFFFFF";
  ctx.textAlign = "center";
  ctx.font = "800 42px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("SIESIE", width / 2, 114);
  ctx.fillStyle = "#CBE3D7";
  ctx.font = "700 20px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("DIRECT STOREFRONT", width / 2, 152);

  // QR container
  const qrSize = 520;
  const qrBoxSize = 568;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = 244;

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 28);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "#E4DDD2";
  ctx.lineWidth = 3;
  ctx.stroke();

  const qrCanvas = document.createElement("canvas");
  await QRCode.toCanvas(qrCanvas, options.url, {
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#17201C",
      light: "#FFFFFF",
    },
  });
  ctx.drawImage(qrCanvas, qrBoxX + (qrBoxSize - qrSize) / 2, qrBoxY + (qrBoxSize - qrSize) / 2, qrSize, qrSize);

  // Worker identity
  ctx.textAlign = "center";
  ctx.fillStyle = "#17201C";
  ctx.font = "800 44px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  const displayName = options.workerName.trim().slice(0, 32) || "Siesie Professional";
  ctx.fillText(displayName, width / 2, 886);

  const subtitle = [options.serviceLabel, options.baseArea].filter(Boolean).join(" · ");
  if (subtitle) {
    ctx.fillStyle = "#4F5D56";
    ctx.font = "600 26px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(subtitle.slice(0, 48), width / 2, 934);
  }

  // Instruction line
  ctx.fillStyle = "#174534";
  ctx.font = "700 24px system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("Scan to view reviews and book directly", width / 2, 1002);

  // Short link footer
  const shortLink = options.url.replace(/^https?:\/\//i, "");
  ctx.fillStyle = "#76837C";
  ctx.font = "500 19px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(shortLink.length > 54 ? `${shortLink.slice(0, 51)}…` : shortLink, width / 2, 1054);

  const slug = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "worker";

  const link = document.createElement("a");
  link.download = `siesie-storefront-${slug}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}
