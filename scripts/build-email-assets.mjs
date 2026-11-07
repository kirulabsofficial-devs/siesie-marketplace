// Builds the images used by Siesie's emails into public/email/, served from the site:
//   kente-strip.png    the woven strip down the left edge of every email (repeats vertically)
//   siesie-lockup.png  the logo, trimmed and on the card colour so it survives dark-mode inversion
// Run: node scripts/build-email-assets.mjs   (needs Playwright's Chromium, already a dev dependency)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const CARD = '#fffffa';
const K = { gold: '#dfa41c', black: '#17130e', green: '#12704a', red: '#a81e14', blue: '#1e40af' };

// One repeat of a vertical kente strip, in device pixels at 2x (shown 20px wide).
// Like the logo: warp-faced blocks (stripes along the strip) alternate with weft-faced
// blocks (bands across it), separated by a dark pick.
const warpA = [['gold', 4], ['black', 3], ['gold', 4], ['green', 7], ['gold', 4], ['black', 3], ['gold', 4], ['green', 7], ['gold', 4]];
const weftB = [['red', 12], ['gold', 6], ['black', 16], ['gold', 6], ['red', 16], ['gold', 6], ['black', 16], ['gold', 6], ['red', 8]];
const warpC = [['green', 3], ['gold', 3], ['blue', 4], ['gold', 4], ['blue', 3], ['gold', 3], ['green', 6], ['gold', 3], ['blue', 3], ['gold', 4], ['blue', 4]];
const weftD = [['black', 12], ['gold', 6], ['green', 16], ['gold', 6], ['black', 16], ['gold', 6], ['green', 16], ['gold', 6], ['black', 8]];
const blocks = [{ warp: warpA, h: 112 }, { weft: weftB }, { warp: warpC, h: 112 }, { weft: weftD }];

const out = new URL('../public/email/', import.meta.url);
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<canvas id="c"></canvas>');

const strip = await page.evaluate(({ blocks, K }) => {
  const W = 40, PICK = 4;
  const height = blocks.reduce((s, b) => s + (b.warp ? b.h : b.weft.reduce((t, [, h]) => t + h, 0)) + PICK, 0);
  const c = document.getElementById('c');
  c.width = W; c.height = height;
  const g = c.getContext('2d');
  let y = 0;
  for (const b of blocks) {
    if (b.warp) {
      let x = 0;
      for (const [colour, w] of b.warp) { g.fillStyle = K[colour]; g.fillRect(x, y, w, b.h); x += w; }
      y += b.h;
    } else {
      for (const [colour, h] of b.weft) { g.fillStyle = K[colour]; g.fillRect(0, y, W, h); y += h; }
    }
    g.fillStyle = K.black; g.fillRect(0, y, W, PICK); y += PICK;
  }
  return { url: c.toDataURL('image/png'), height };
}, { blocks, K });
await writeFile(new URL('kente-strip.png', out), Buffer.from(strip.url.split(',')[1], 'base64'));

const lockup = (await readFile(new URL('../public/siesie-logo-lockup.png', import.meta.url))).toString('base64');
const logo = await page.evaluate(async ({ src, bg, width }) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.getElementById('c');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, img.width, img.height);
  let x0 = img.width, y0 = img.height, x1 = 0, y1 = 0;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (data[(y * img.width + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, height = Math.round((width * h) / w);
  c.width = width; c.height = height;
  g.fillStyle = bg; g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x0, y0, w, h, 0, 0, width, height);
  return { url: c.toDataURL('image/png'), width, height };
}, { src: `data:image/png;base64,${lockup}`, bg: CARD, width: 256 });
await writeFile(new URL('siesie-lockup.png', out), Buffer.from(logo.url.split(',')[1], 'base64'));

await browser.close();
console.log(`kente-strip.png 40x${strip.height} (shown 20x${strip.height / 2}); siesie-lockup.png ${logo.width}x${logo.height} (shown ${logo.width / 2}x${logo.height / 2})`);
