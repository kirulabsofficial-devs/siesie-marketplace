/*
 * Siesie's email layout. Every email is a card with a kente strip sewn down its left
 * edge, woven from the same warp and weft blocks as the logo. Receipts sit on a
 * printed slip with a stamp. Built from tables and inline styles so Gmail, Outlook and
 * Apple Mail agree; web fonts load where the client allows and fall back cleanly.
 *
 * Plain TypeScript with no Deno or npm imports: Edge Functions, tests and the
 * template build script all use it.
 */

export type Inline = string | { b: string } | { m: string } | { a: string; href: string };
export type Para = string | Inline[];
export type Category = "booking" | "payment" | "payout" | "refund" | "dispute" | "account" | "admin";
export type Ink = "green" | "blue" | "olive" | "red";

export interface SlipRow {
  label: string;
  value: string;
  /** Long references and IDs: smaller mono that may wrap anywhere. */
  code?: boolean;
}
export interface Slip {
  heading: string;
  number?: string;
  stamp?: { text: string; ink: Ink };
  rows: SlipRow[];
  total?: { label: string; value: string };
}
export interface ListItem {
  text: string;
  href?: string;
  meta?: string;
}
export interface EmailContent {
  subject: string;
  /** Inbox preview line. */
  preheader: string;
  category: Category;
  /** Small line above the title, usually the booking reference. */
  ref?: string;
  title: string;
  greeting?: string;
  body: Para[];
  /** Someone's own words: a pro's note, a customer's description, an admin's decision. */
  note?: { by: string; text: string };
  slip?: Slip;
  list?: ListItem[];
  action?: { label: string; href: string };
  after?: Para[];
  /** Why this person got the email. */
  reason: string;
}
export interface Brand {
  /** Site origin for links, e.g. https://siesie.app */
  site: string;
  /** Origin serving /email/*.png. */
  assets: string;
  whatsapp: string;
  supportEmail: string;
}

// Sage theme and the kente palette from the logo.
const C = {
  ground: "#f6f2d3",
  card: "#fffffa",
  slip: "#fffdf0",
  ink: "#232b14",
  soft: "#4c5634",
  faint: "#5f6649",
  olive: "#3e4f21",
  oliveMid: "#556b2f",
  rule: "#e3d5b2",
  dots: "#cdc69c",
  onOlive: "#fffaee",
  gold: "#dfa41c",
  black: "#17130e",
  green: "#12704a",
  red: "#a81e14",
  blue: "#1e40af",
};
const CATEGORY: Record<Category, { label: string; swatch: string }> = {
  booking: { label: "Booking", swatch: C.green },
  payment: { label: "Payment", swatch: C.gold },
  payout: { label: "Payout", swatch: C.gold },
  refund: { label: "Refund", swatch: C.blue },
  dispute: { label: "Dispute", swatch: C.red },
  account: { label: "Account", swatch: C.blue },
  admin: { label: "Admin", swatch: C.black },
};
const INK: Record<Ink, string> = { green: C.green, blue: C.blue, olive: C.olive, red: C.red };

const SANS = "'Bricolage Grotesque',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const DISPLAY = "'Bricolage Grotesque','Helvetica Neue',Helvetica,Arial,sans-serif";
const MONO = "'Atkinson Hyperlegible Mono','SFMono-Regular',Menlo,Consolas,'Liberation Mono','Courier New',monospace";
const FONTS = "https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible+Mono:wght@400;700&family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,700;12..96,800&display=swap";

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const multiline = (s: string) => escapeHtml(s.trim()).replace(/\r?\n/g, "<br>");

function inlineHtml(p: Para, link: string) {
  const parts = typeof p === "string" ? [p] : p;
  return parts
    .map((x) => {
      if (typeof x === "string") return escapeHtml(x);
      if ("b" in x) return `<strong style="font-weight:700;color:${C.ink};">${escapeHtml(x.b)}</strong>`;
      if ("m" in x) return `<span style="font-family:${MONO};font-size:0.94em;">${escapeHtml(x.m)}</span>`;
      return `<a href="${escapeHtml(x.href)}" style="color:${link};text-decoration:underline;">${escapeHtml(x.a)}</a>`;
    })
    .join("");
}
function inlineText(p: Para) {
  const parts = typeof p === "string" ? [p] : p;
  return parts.map((x) => (typeof x === "string" ? x : "b" in x ? x.b : "m" in x ? x.m : `${x.a} (${x.href})`)).join("");
}

const row = (inner: string, top = 0) => `<tr><td style="padding:${top}px 0 0 0;">${inner}</td></tr>`;
const p = (html: string, size = 16, line = 25, color = C.ink, margin = "0") =>
  `<p style="margin:${margin};font-family:${SANS};font-size:${size}px;line-height:${line}px;color:${color};word-break:break-word;overflow-wrap:anywhere;">${html}</p>`;

function header(c: EmailContent, b: Brand) {
  const cat = CATEGORY[c.category];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><a href="${escapeHtml(b.site)}" style="text-decoration:none;"><img src="${escapeHtml(b.assets)}/email/siesie-lockup.png" width="128" height="28" alt="Siesie" style="display:block;border:0;outline:none;width:128px;height:28px;font-family:${DISPLAY};font-size:22px;font-weight:800;line-height:28px;color:${C.ink};"></a></td>
<td valign="middle" align="right" style="font-family:${MONO};font-size:11px;line-height:14px;letter-spacing:0.16em;text-transform:uppercase;color:${C.soft};white-space:nowrap;"><span style="display:inline-block;width:8px;height:8px;background:${cat.swatch};margin:0 8px 2px 0;vertical-align:middle;"></span>${cat.label}</td>
</tr></table>`;
}

function note(n: { by: string; text: string }) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="3" bgcolor="${C.gold}" style="width:3px;background:${C.gold};font-size:0;line-height:0;">&nbsp;</td>
<td bgcolor="${C.slip}" style="background:${C.slip};padding:14px 18px 16px;">
<p style="margin:0 0 6px;font-family:${MONO};font-size:11px;line-height:14px;letter-spacing:0.14em;text-transform:uppercase;color:${C.soft};">${escapeHtml(n.by)}</p>
${p(multiline(n.text), 15, 23)}
</td></tr></table>`;
}

function slip(s: Slip) {
  const stamp = s.stamp
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right"><tr><td style="border:3px double ${INK[s.stamp.ink]};padding:5px 10px 4px 12px;font-family:${MONO};font-size:13px;line-height:15px;font-weight:700;letter-spacing:0.2em;text-transform:uppercase;color:${INK[s.stamp.ink]};white-space:nowrap;">${escapeHtml(s.stamp.text)}</td></tr></table>`
    : "";
  const rows = s.rows
    .map((r, i) => {
      const last = i === s.rows.length - 1 && !s.total;
      const line = last ? "" : `border-bottom:1px dotted ${C.dots};`;
      const value = r.code
        ? `font-family:${MONO};font-size:12px;line-height:18px;word-break:break-all;`
        : `font-family:${MONO};font-size:14px;line-height:20px;`;
      return `<tr>
<td valign="top" style="padding:10px 12px 10px 0;${line}font-family:${SANS};font-size:14px;line-height:20px;color:${C.soft};width:40%;">${escapeHtml(r.label)}</td>
<td valign="top" align="right" style="padding:10px 0;${line}${value}color:${C.ink};">${escapeHtml(r.value)}</td>
</tr>`;
    })
    .join("");
  const total = s.total
    ? `<tr><td colspan="2" style="padding:4px 0 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:2px solid ${C.ink};"><tr>
<td valign="bottom" style="padding:12px 12px 0 0;font-family:${MONO};font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${C.ink};">${escapeHtml(s.total.label)}</td>
<td valign="bottom" align="right" style="padding:12px 0 0;font-family:${MONO};font-size:21px;line-height:24px;font-weight:700;color:${C.ink};white-space:nowrap;">${escapeHtml(s.total.value)}</td>
</tr></table></td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.slip}" style="background:${C.slip};border:1px solid ${C.rule};">
<tr><td style="padding:18px 20px 4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><p style="margin:0;font-family:${MONO};font-size:11px;line-height:14px;letter-spacing:0.16em;text-transform:uppercase;color:${C.soft};">${escapeHtml(s.heading)}</p>${s.number ? `<p style="margin:3px 0 0;font-family:${MONO};font-size:13px;line-height:18px;color:${C.ink};word-break:break-all;">${escapeHtml(s.number)}</p>` : ""}</td>
<td valign="middle" align="right" style="padding-left:12px;">${stamp}</td>
</tr></table></td></tr>
<tr><td style="padding:6px 20px 18px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}${total}</table></td></tr>
</table>`;
}

function list(items: ListItem[]) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${C.rule};">${items
    .map(
      (it) => `<tr><td style="padding:14px 0;border-bottom:1px solid ${C.rule};">
${p(it.href ? `<a href="${escapeHtml(it.href)}" style="color:${C.ink};text-decoration:none;">${escapeHtml(it.text)}</a>` : escapeHtml(it.text), 15, 22)}
${it.meta || it.href ? `<p style="margin:4px 0 0;font-family:${MONO};font-size:12px;line-height:16px;color:${C.soft};">${it.meta ? escapeHtml(it.meta) : ""}${it.meta && it.href ? " &middot; " : ""}${it.href ? `<a href="${escapeHtml(it.href)}" style="color:${C.oliveMid};">Open</a>` : ""}</p>` : ""}
</td></tr>`,
    )
    .join("")}</table>`;
}

function button(a: { label: string; href: string }) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td bgcolor="${C.olive}" style="background:${C.olive};border-radius:6px;border-bottom:4px solid ${C.gold};mso-padding-alt:14px 24px;">
<a href="${escapeHtml(a.href)}" style="display:inline-block;padding:14px 24px;font-family:${SANS};font-size:16px;line-height:20px;font-weight:700;color:${C.onOlive};text-decoration:none;border-radius:6px;">${escapeHtml(a.label)}</a>
</td></tr></table>`;
}

export function renderHtml(c: EmailContent, b: Brand) {
  const blocks: string[] = [];
  blocks.push(row(header(c, b)));
  blocks.push(`<tr><td style="padding:22px 0 0;font-size:0;line-height:0;border-bottom:1px solid ${C.rule};">&nbsp;</td></tr>`);
  if (c.ref) blocks.push(row(`<p style="margin:0;font-family:${MONO};font-size:12px;line-height:16px;letter-spacing:0.06em;color:${C.oliveMid};word-break:break-word;">${escapeHtml(c.ref)}</p>`, 26));
  blocks.push(row(`<h1 class="s-h1" style="margin:0;font-family:${DISPLAY};font-size:32px;line-height:32px;font-weight:800;letter-spacing:-0.02em;text-transform:uppercase;color:${C.ink};">${escapeHtml(c.title)}</h1>`, c.ref ? 10 : 26));
  const prose = [...(c.greeting ? [c.greeting] : []), ...c.body];
  prose.forEach((para, i) => blocks.push(row(p(inlineHtml(para, C.olive)), i === 0 ? 22 : 12)));
  if (c.note) blocks.push(row(note(c.note), 20));
  if (c.slip) blocks.push(row(slip(c.slip), 24));
  if (c.list?.length) blocks.push(row(list(c.list), 20));
  if (c.action) blocks.push(row(button(c.action), 28));
  (c.after ?? []).forEach((para, i) => blocks.push(row(p(inlineHtml(para, C.oliveMid), 14, 21, C.soft), i === 0 ? 24 : 8)));

  const strip = `${escapeHtml(b.assets)}/email/kente-strip.png`;
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(c.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>body,table,td,p,a,h1,span{font-family:Arial,Helvetica,sans-serif !important;}</style><![endif]-->
<!--[if !mso]><!--><link href="${FONTS}" rel="stylesheet"><!--<![endif]-->
<style>
:root{color-scheme:light only;supported-color-schemes:light only;}
body{margin:0;padding:0;width:100% !important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;background:${C.ground};}
table,td{mso-table-lspace:0pt;mso-table-rspace:0pt;}
img{-ms-interpolation-mode:bicubic;}
@media (max-width:520px){
.s-outer{padding:12px 8px 28px !important;}
.s-pad{padding:22px 18px 26px 18px !important;}
.s-h1{font-size:26px !important;line-height:27px !important;}
.s-foot{padding:20px 14px 0 46px !important;}
}
</style>
</head>
<body style="margin:0;padding:0;background:${C.ground};">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.ground};opacity:0;">${escapeHtml(c.preheader)}${"&#8199;&#65279;&#847; ".repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.ground}" style="background:${C.ground};">
<tr><td align="center" class="s-outer" style="padding:28px 12px 40px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.rule};">
<tr>
<td width="20" bgcolor="${C.gold}" background="${strip}" style="width:20px;min-width:20px;background-color:${C.gold};background-image:url('${strip}');background-repeat:repeat-y;background-position:0 0;background-size:20px auto;font-size:0;line-height:0;">&nbsp;</td>
<td class="s-pad" style="padding:28px 36px 34px 30px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${blocks.join("\n")}
</table>
</td>
</tr>
</table>
</td></tr>
<tr><td class="s-foot" style="padding:22px 24px 0 51px;">
<p style="margin:0;font-family:${SANS};font-size:13px;line-height:20px;font-weight:700;color:${C.soft};">Siesie &middot; Tiling, cleaning and home maintenance in Accra, Tema and Kumasi</p>
<p style="margin:6px 0 0;font-family:${SANS};font-size:13px;line-height:20px;color:${C.soft};">Questions? WhatsApp <a href="https://wa.me/${b.whatsapp.replace(/\D/g, "")}" style="color:${C.olive};text-decoration:underline;white-space:nowrap;">${escapeHtml(b.whatsapp)}</a> or email <a href="mailto:${escapeHtml(b.supportEmail)}" style="color:${C.olive};text-decoration:underline;">${escapeHtml(b.supportEmail)}</a>.</p>
<p style="margin:12px 0 0;font-family:${SANS};font-size:12px;line-height:18px;color:${C.faint};">${escapeHtml(c.reason)} Siesie never asks for your MoMo PIN, card details or password by email or phone.</p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

export function renderText(c: EmailContent, b: Brand) {
  const out: string[] = [];
  if (c.ref) out.push(c.ref);
  out.push(c.title.toUpperCase(), "");
  if (c.greeting) out.push(c.greeting, "");
  for (const para of c.body) out.push(inlineText(para), "");
  if (c.note) out.push(`${c.note.by}:`, c.note.text.trim(), "");
  if (c.slip) {
    out.push(`${c.slip.heading.toUpperCase()}${c.slip.number ? ` ${c.slip.number}` : ""}${c.slip.stamp ? ` [${c.slip.stamp.text.toUpperCase()}]` : ""}`);
    for (const r of c.slip.rows) out.push(`${r.label}: ${r.value}`);
    if (c.slip.total) out.push(`${c.slip.total.label}: ${c.slip.total.value}`);
    out.push("");
  }
  for (const it of c.list ?? []) out.push(`- ${it.text}${it.meta ? ` (${it.meta})` : ""}${it.href ? `\n  ${it.href}` : ""}`);
  if (c.list?.length) out.push("");
  if (c.action) out.push(`${c.action.label}: ${c.action.href}`, "");
  for (const para of c.after ?? []) out.push(inlineText(para), "");
  out.push("--", "Siesie · Tiling, cleaning and home maintenance in Accra, Tema and Kumasi", `Questions? WhatsApp ${b.whatsapp} or email ${b.supportEmail}.`,`${c.reason} Siesie never asks for your MoMo PIN, card details or password by email or phone.`);
  return out.join("\n");
}

export function renderEmail(c: EmailContent, b: Brand) {
  return { subject: c.subject, html: renderHtml(c, b), text: renderText(c, b) };
}
