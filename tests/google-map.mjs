import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The nearby-professionals map on real Google Maps.
//
// tests/marketplace-regression.mjs covers the map page on the built-in vector map, which
// is what every build without a Maps key shows. This one loads Google Maps itself and
// checks the things only it has: the base map, markers placed by Google's projection,
// zoom, satellite view, full screen and "Search this area".
//
// With no key it uses Google's keyless preview, which works but is dimmed and stamped
// "For development purposes only". To see the real thing, run it with your key:
//   $env:VITE_GOOGLE_MAPS_API_KEY = "AIza..."; npm run test:map
// It needs an Internet connection, so it is not part of `npm test` or CI.
process.env.VITE_GOOGLE_MAPS_API_KEY ||= 'keyless';
const keyless = process.env.VITE_GOOGLE_MAPS_API_KEY === 'keyless';
const { startServer } = await import('../server/index.mjs');

const directory = await mkdtemp(join(tmpdir(), 'siesie-map-'));
const app = await startServer({ port: 0, databasePath: join(directory, 'test.sqlite'), dev: true, testMode: true });
const base = `http://127.0.0.1:${app.server.address().port}`;
await mkdir('test-results', { recursive: true });
let browser, refusing;
const errors = [];
const WAIT = 45_000;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, geolocation: { latitude: 5.6358, longitude: -0.1558 }, permissions: ['geolocation'] });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(base + '/map');
  await page.getByRole('heading', { name: 'Nearby professionals map', exact: true }).waitFor();
  const map = page.getByRole('region', { name: 'Interactive nearby professionals map' });
  await map.locator('[data-map-surface="google"]').waitFor({ state: 'attached', timeout: WAIT });
  assert.equal(await map.locator('[data-map-surface="vector"]').count(), 0, 'Google Maps replaces the built-in map');
  // The keyless preview announces itself with a dialog; a real key shows none.
  const notice = page.getByRole('button', { name: 'OK', exact: true });
  if (keyless) { await notice.click({ timeout: WAIT }); }
  // Tiles can take a few seconds on a slow connection; screenshots wait for them.
  const drawn = () => map.locator('[data-map-tiles="loaded"]').waitFor({ state: 'attached', timeout: WAIT });
  await drawn();
  console.log(`PASS Google Maps loads on the map page${keyless ? ' (keyless preview)' : ' with the configured key'}`);

  // Everyone within the default 2 km is on the map, as a marker or inside a group.
  const markers = map.locator('button[data-worker-marker]');
  const groups = map.locator('button[data-worker-cluster]');
  await page.waitForFunction(() => document.querySelectorAll('button[data-worker-marker], button[data-worker-cluster]').length > 0, null, { timeout: WAIT });
  const shown = async () => (await markers.count()) + (await groups.evaluateAll((nodes) => nodes.reduce((sum, node) => sum + Number(node.dataset.workerCluster), 0)));
  assert.equal(await shown(), 3, 'The three seeded professionals near East Legon are all represented');
  assert.equal(await map.locator('[data-customer-pin]').count(), 1, 'The search point is marked');
  assert.match(await map.getByText(/km radius$/).first().innerText(), /^2 km radius$/);
  for (let i = 0; i < await markers.count(); i++) assert.ok(Number(await markers.nth(i).getAttribute('data-worker-distance-km')) <= 2);
  // Markers are placed by Google's projection: they must sit inside the map, not piled in a corner.
  const frame = await map.locator('[data-map-surface="google"]').boundingBox();
  const spots = await map.locator('button[data-worker-marker], button[data-worker-cluster], [data-customer-pin]').evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
  for (const spot of spots) assert.ok(spot.x > frame.x && spot.x < frame.x + frame.width && spot.y > frame.y && spot.y < frame.y + frame.height, 'A marker is positioned outside the map');
  assert.ok(new Set(spots.map((spot) => `${Math.round(spot.x)},${Math.round(spot.y)}`)).size > 1, 'Markers are spread out, not stacked on one point');
  await drawn();
  await page.screenshot({ path: 'test-results/google-map-desktop.png' });
  console.log('PASS Professionals, the search point and the radius are drawn in the right places on Google Maps');

  // Zooming in separates any group into individual faces.
  const zoomIn = map.getByRole('button', { name: 'Zoom in', exact: true });
  for (let i = 0; i < 3 && (await groups.count()) > 0; i++) { await zoomIn.click(); await page.waitForTimeout(700); }
  await page.waitForFunction(() => document.querySelectorAll('button[data-worker-marker]').length === 3, null, { timeout: WAIT });
  await map.getByRole('button', { name: 'Zoom out', exact: true }).click();
  console.log('PASS Zoom controls drive Google Maps and groups open into individual professionals');

  // Selecting a professional opens their card; the map keeps them in view.
  await map.getByRole('button', { name: 'Center map on my location', exact: true }).click();
  await zoomIn.click(); await zoomIn.click();
  await page.waitForTimeout(900);
  const kwame = map.locator('button[data-worker-marker="w_kwame"]');
  await kwame.waitFor({ state: 'visible', timeout: WAIT });
  await kwame.click();
  const card = map.getByRole('dialog', { name: /Selected professional: Kwame Asante/ });
  await card.waitFor({ state: 'visible' });
  assert.equal(await kwame.getAttribute('aria-pressed'), 'true');
  await drawn();
  await page.screenshot({ path: 'test-results/google-map-selected.png' });
  // A tap on empty map closes the card.
  await page.mouse.click(frame.x + 60, frame.y + 60);
  await card.waitFor({ state: 'hidden' });
  console.log('PASS A marker opens the professional\'s card and a tap on the map closes it');

  // Picking someone in the list below selects them on the map too.
  await page.getByRole('heading', { name: 'Abena Mensah', exact: true }).first().click();
  await map.getByRole('dialog', { name: /Selected professional: Abena Mensah/ }).waitFor({ state: 'visible' });
  await map.getByRole('button', { name: 'Close worker card', exact: true }).click();
  console.log('PASS Choosing a professional in the list selects them on the map');

  // Satellite view and back.
  await map.getByRole('button', { name: 'Show satellite view', exact: true }).click();
  await map.getByRole('button', { name: 'Show the street map', exact: true }).waitFor();
  await page.waitForTimeout(1500);
  await drawn();
  await page.screenshot({ path: 'test-results/google-map-satellite.png' });
  await map.getByRole('button', { name: 'Show the street map', exact: true }).click();
  console.log('PASS Satellite view toggles');

  // Full screen: the map fills the window, Escape leaves it.
  await map.getByRole('button', { name: 'Open full screen map', exact: true }).click();
  await page.waitForFunction(() => { const r = document.querySelector('section[aria-label="Interactive nearby professionals map"]').getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }, null, { timeout: WAIT });
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden', 'The page behind a full-screen map does not scroll');
  await page.waitForTimeout(800);
  await drawn();
  await page.screenshot({ path: 'test-results/google-map-fullscreen.png' });
  // In full screen one drag pans the map. Drag far enough to offer a search of the new area.
  const centre = { x: 720, y: 520 };
  await page.mouse.move(centre.x, centre.y); await page.mouse.down();
  await page.mouse.move(centre.x - 260, centre.y - 120, { steps: 12 }); await page.mouse.move(centre.x - 520, centre.y - 240, { steps: 12 }); await page.mouse.up();
  const searchHere = map.getByRole('button', { name: 'Search this area', exact: true });
  await searchHere.waitFor({ state: 'visible', timeout: WAIT });
  const before = await map.locator('[data-customer-pin]').getAttribute('aria-label');
  await searchHere.click();
  await page.waitForFunction((label) => document.querySelector('[data-customer-pin]')?.getAttribute('aria-label') !== label, before, { timeout: WAIT });
  assert.match(await map.locator('[data-customer-pin]').getAttribute('aria-label'), /^Search point: Searching · /);
  await searchHere.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await map.getByRole('button', { name: 'Open full screen map', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.body.style.overflow), '', 'Leaving full screen restores page scrolling');
  console.log('PASS Full screen fills the window; dragging the map offers "Search this area" and moves the search point there');

  // Going back to GPS returns the search to the person's own location.
  await map.getByRole('button', { name: /Use my GPS|GPS active/ }).click();
  await page.waitForFunction(() => /^Search point: You · /.test(document.querySelector('[data-customer-pin]')?.getAttribute('aria-label') || ''), null, { timeout: WAIT });
  await page.waitForFunction(() => document.querySelectorAll('button[data-worker-marker], button[data-worker-cluster]').length > 0, null, { timeout: WAIT });
  console.log('PASS Using GPS again returns the search to your own location');

  // Phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'The map page does not overflow on a phone');
  await map.scrollIntoViewIfNeeded();
  await drawn();
  await page.screenshot({ path: 'test-results/google-map-mobile.png' });
  console.log('PASS The map fits a phone screen');

  assert.deepEqual(errors, []);
  console.log('PASS No browser errors on the Google map');

  // When Google refuses to draw the map for a key (billing off, API not enabled), the page
  // must switch to the built-in map, not leave Google's error box on screen. A made-up key
  // is always refused. gm_authFailure is silenced so that only Google's error box can trigger
  // the switch, which is what happens with billing errors.
  process.env.VITE_GOOGLE_MAPS_API_KEY = 'AIza' + 'SiesieTestOnlyNotARealKey' + '0'.repeat(10);
  refusing = await startServer({ port: 0, databasePath: join(directory, 'refusing.sqlite'), dev: true, testMode: true });
  const refusingBase = `http://127.0.0.1:${refusing.server.address().port}`;
  const strict = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await strict.addInitScript(() => { Object.defineProperty(window, 'gm_authFailure', { configurable: false, get: () => () => {}, set: () => {} }); });
  const visitor = await strict.newPage();
  const scripts = [], warnings = [];
  visitor.on('request', (request) => { if (request.url().startsWith('https://maps.googleapis.com/maps/api/js')) scripts.push(request.url()); });
  visitor.on('console', (message) => { if (message.type() === 'warning' && message.text().startsWith('Siesie map:')) warnings.push(message.text()); });
  visitor.on('pageerror', (error) => errors.push(error.message));
  await visitor.goto(refusingBase + '/map');
  const refusedMap = visitor.getByRole('region', { name: 'Interactive nearby professionals map' });
  await refusedMap.locator('[data-map-surface="google"]').waitFor({ state: 'attached', timeout: WAIT });
  await refusedMap.locator('[data-map-surface="vector"]').waitFor({ state: 'attached', timeout: WAIT });
  assert.equal(await visitor.getByText(/load Google Maps correctly/).count(), 0, "Google's error box goes with the Google map");
  assert.ok(warnings.some((text) => /refused to show the map/.test(text)), 'The console says why the built-in map is shown');
  assert.ok(await visitor.evaluate(() => Number(localStorage.getItem('siesie.maps.refused')) > 0), 'The refusal is remembered');
  await refusedMap.locator('button[data-worker-marker]').first().waitFor({ state: 'visible' });
  await visitor.screenshot({ path: 'test-results/google-map-refused-fallback.png' });
  const loadsBefore = scripts.length;
  assert.ok(loadsBefore >= 1);
  await visitor.reload();
  await refusedMap.locator('[data-map-surface="vector"]').waitFor({ state: 'attached', timeout: WAIT });
  await refusedMap.locator('button[data-worker-marker]').first().waitFor({ state: 'visible' });
  assert.equal(await refusedMap.locator('[data-map-surface="google"]').count(), 0);
  assert.equal(scripts.length, loadsBefore, 'The next visit goes straight to the built-in map without loading Google');
  assert.deepEqual(errors, []);
  console.log('PASS When Google refuses to show the map, the built-in map replaces it and later visits skip Google for a while');
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: 'test-results/google-map-failure.png' }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  await browser?.close(); await refusing?.close(); await app.close(); await rm(directory, { recursive: true, force: true });
}
