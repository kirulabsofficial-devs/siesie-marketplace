// Renders every Siesie email with sample data into test-results/email-previews/,
// with an index page, and (with --shots) phone and desktop screenshots.
//   node scripts/preview-emails.mjs [--shots] [--local]
// --local loads the images from public/ instead of https://siesie.app.
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { renderEmail } from '../supabase/functions/_shared/mail/layout.ts';
import { compose, MAIL_KINDS } from '../supabase/functions/_shared/mail/templates.ts';
import { authEmails } from '../supabase/functions/_shared/mail/auth.ts';
import { adminDigest } from '../supabase/functions/_shared/alerts.ts';
import { siesieBrand } from '../supabase/functions/_shared/mail/outbox.ts';

const site = 'https://siesie.app';
const local = process.argv.includes('--local');
const brand = { ...siesieBrand(site), ...(local ? { assets: pathToFileURL('public').href } : {}) };
const job = { jobId: 'SS-MHX4Q2KD-7F3A', title: 'Retile the bathroom floor', service: 'tiling', area: 'East Legon', customerName: 'Ama Owusu', workerName: 'Kwame Mensah' };
const quote = { amount: 1850, date: '2026-11-12', note: 'Price covers removing the old tiles, levelling the floor and fixing new 60×60 porcelain. You buy the tiles; I bring adhesive and grout.', commissionPct: 5 };
const payment = { reference: 'sie_4df955d5558043e2b95805e4d95f50ce', amount: 1850, channel: 'momo', network: 'mtn', payer: 'MoMo ••• 567', paidAt: '2026-11-08T09:41:00Z' };
const samples = {
  new_booking: [{ ...job, preferredDate: '2026-11-12', scope: 'The bathroom floor tiles are cracked near the shower and a few are loose. About 6 square metres. We would like it redone before the end of the month.' }, 'Kwame Mensah'],
  quote_received: [{ ...job, quote }, 'Ama Owusu'],
  booking_declined: [{ ...job, reason: "I'm fully booked until December. Sorry about that." }, 'Ama Owusu'],
  booking_cancelled: [{ ...job, wasQuoted: true }, 'Kwame Mensah'],
  payment_receipt: [{ ...job, payment, quote }, 'Ama Owusu'],
  payment_secured: [{ ...job, payment, quote }, 'Kwame Mensah'],
  work_completed: [{ ...job, confirmBy: '2026-11-15T16:30:00Z', note: 'All done. Please keep the floor dry for 24 hours so the grout can set.' }, 'Ama Owusu'],
  dispute_opened: [{ ...job, reason: 'poor_quality', details: 'Three tiles near the door are already loose and the grout lines are uneven.' }, 'Kwame Mensah'],
  dispute_resolved: [{ ...job, quote, commissionPct: 5, to: 'customer', resolution: { outcome: 'split', toWorker: 1300, toCustomer: 550, note: 'Most of the floor is sound. The area by the door needs redoing, so part of the payment goes back to the customer.' } }, 'Ama Owusu'],
  payout_receipt: [{ ...job, quote, payout: { gross: 1850, commission: 92.5, net: 1757.5, destination: 'MoMo 024 ••• 567', status: 'sent', sentAt: '2026-11-15T18:05:00Z', reference: 'MP261115.1805.C47291', manual: true } }, 'Kwame Mensah'],
  refund_receipt: [{ ...job, payment, processedAt: '2026-11-18T10:12:00Z', refund: { amount: 550, destination: 'MoMo ••• 567', reference: payment.reference, status: 'processed' } }, 'Ama Owusu'],
  payment_unapplied: [{ jobId: job.jobId, title: job.title, amount: 1850, reference: 'sie_91c0aa7e0f3b4b6d9b1e2c3d4e5f6a7b' }, 'Ama Owusu'],
  verification_approved: [{ name: 'Kwame Mensah' }, 'Kwame Mensah'],
  verification_rejected: [{ name: 'Kwame Mensah', note: 'The photo of your Ghana Card is blurry, so we can\'t read the number. Please take it again in good light.' }, 'Kwame Mensah'],
  partner_approved: [{ name: 'Kofi Antwi', businessName: 'Antwi Paints', area: 'Madina', code: 'PM-7KQ2XM', sharePct: 20, bonusAmount: 20, bonusAfter: 1000, email: 'kofi@example.com' }, 'Kofi Antwi'],
  partner_declined: [{ name: 'Kofi Antwi', businessName: 'Antwi Paints', reason: 'We already have a Partner Manager in Madina. We will keep your details for nearby areas.' }, 'Kofi Antwi'],
  partner_paid: [{ name: 'Kofi Antwi', amount: 86.4, jobs: 7, bonuses: 2, destination: 'MTN MoMo 0245550101 (Kofi Antwi)', reference: 'MP261215.1005.C00012' }, 'Kofi Antwi'],
};

const outDir = new URL('../test-results/email-previews/', import.meta.url);
await mkdir(outDir, { recursive: true });
const rendered = [];
const unsampled = MAIL_KINDS.filter((kind) => !samples[kind]);
if (unsampled.length) console.log(`No sample data yet for: ${unsampled.join(', ')}`);
for (const kind of MAIL_KINDS.filter((k) => samples[k])) {
  const [data, name] = samples[kind];
  const content = compose(kind, data, { name }, site);
  if (!content) throw new Error(`No template for ${kind}`);
  rendered.push({ file: `${kind}.html`, ...renderEmail(content, brand) });
}
for (const a of authEmails(brand)) rendered.push({ file: `auth-${a.id}.html`, subject: a.subject, html: a.html.replaceAll('{{ .ConfirmationURL }}', 'https://siesie.app/login?sample=1').replace(/{{ if \.Data\.name }}Hi {{ \.Data\.name }},{{ else }}Hello,{{ end }}/, 'Hi Ama Owusu,'), text: '' });
const digest = adminDigest({ name: 'Efua Boateng', notices: [
  { id: '1', text: 'Send GH₵ 1,665.00 to the worker for “Retile the bathroom floor”, then record the transaction in Payouts.', at: '2026-11-15T18:01:00Z', path: '/admin/payouts' },
  { id: '2', text: 'New dispute on “Deep clean before moving in”. The payment is on hold until an admin decides.', at: '2026-11-15T18:03:00Z', path: '/admin/disputes/SS-MHX9A1B2-C3D4' },
  { id: '3', text: 'Yaw Darko sent their ID for verification.', at: '2026-11-15T18:07:00Z', path: '/admin/verifications' },
] }, brand);
rendered.push({ file: 'admin-digest.html', ...digest });

for (const r of rendered) await writeFile(new URL(r.file, outDir), r.html);
await writeFile(new URL('index.html', outDir), `<!doctype html><meta charset="utf-8"><title>Siesie emails</title><body style="margin:0;font-family:system-ui;background:#e9e4c4">${rendered.map((r) => `<section style="padding:24px"><h2 style="font:600 14px system-ui;margin:0 0 8px">${r.file} · ${r.subject.replace(/</g, '&lt;')}</h2><iframe src="${r.file}" style="width:680px;height:1100px;border:0;background:#fff"></iframe></section>`).join('')}</body>`);
const sizes = rendered.map((r) => Buffer.byteLength(r.html)).sort((a, b) => b - a);
console.log(`Wrote ${rendered.length} emails to test-results/email-previews/ (largest ${(sizes[0] / 1024).toFixed(1)} KB).`);

if (process.argv.includes('--shots')) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  for (const [label, width] of [['desktop', 680], ['phone', 390]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    // --nofonts shows what Gmail shows: it ignores web fonts, so the fallbacks apply.
    if (process.argv.includes('--nofonts')) await page.route('https://fonts.googleapis.com/**', (r) => r.abort());
    for (const r of rendered) {
      await page.goto(new URL(r.file, outDir).href);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.screenshot({ path: new URL(`${r.file.replace('.html', '')}.${label}.png`, outDir).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: true });
    }
    await page.close();
  }
  await browser.close();
  console.log('Screenshots written.');
}
