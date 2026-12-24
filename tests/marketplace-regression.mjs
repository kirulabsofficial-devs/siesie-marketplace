// Extended compatibility checks for the existing browser-local demo journeys.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server/index.mjs';

const directory = await mkdtemp(join(tmpdir(), 'siesie-marketplace-'));
const app = await startServer({ port: 0, databasePath: join(directory, 'test.sqlite'), dev: true, testMode: true });
const base = `http://127.0.0.1:${app.server.address().port}`;
await mkdir('test-results', { recursive: true });
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The admin, professional and legal pages are fetched on demand and show a placeholder first,
  // so a quiet network alone does not mean the page has been drawn.
  const visit = async (path) => { await page.goto(base + path); await page.waitForLoadState('networkidle'); await page.locator('[data-route-loading]').waitFor({ state: 'detached' }); };
  const role = async (name) => {
    if (await page.getByRole('button', { name: 'Switch view' }).isVisible()) await page.getByRole('button', { name: 'Switch view' }).click();
    await page.getByRole('button', { name: `View prototype as ${name}`, exact: true }).click();
    await page.waitForURL(base + ({ customer: '/jobs', worker: '/work', admin: '/admin' })[name]);
  };
  await visit('/');
  const results = await page.evaluate(`(${await readFile('tests/store_contract.js', 'utf8')})()`);
  results.forEach((result) => console.log('PASS ' + result));
  await visit('/'); await role('admin');
  await visit('/admin/disputes/SS-10455');
  await page.getByLabel('Decision', { exact: true }).selectOption('split');
  await page.getByLabel('Worker allocation before fee (GH₵)').fill('400');
  await page.getByLabel('Reason for the decision').fill('Pay for the pipe repair; refund the unfinished ceiling repair.');
  await page.getByRole('button', { name: 'Review decision' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record test resolution' }).click();
  await page.getByRole('heading', { name: 'Decision recorded', exact: true }).waitFor();
  await visit('/admin/transactions');
  await page.getByLabel('Search transactions').fill('SS-10455');
  await page.getByLabel('Payment state').selectOption('split');
  assert.equal(await page.locator('summary').count(), 1);
  await page.locator('summary').click();
  await page.getByRole('heading', { name: 'Payment record' }).waitFor();
  console.log('PASS Dispute decision, filtered transaction and receipt journey');

  // A new pro signs up signed out: /join sends admins to their dashboard.
  await visit('/');
  if (!(await page.getByRole('button', { name: 'Log out of prototype' }).isVisible())) await page.getByRole('button', { name: 'Switch view' }).click();
  await page.getByRole('button', { name: 'Log out of prototype' }).click();
  await page.getByRole('button', { name: 'Log out of prototype' }).waitFor({ state: 'detached' });
  await visit('/join');
  const next = (name = 'Next') => page.getByRole('button', { name, exact: true }).click();
  const asks = (title) => page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  await page.getByLabel('Full name', { exact: true }).fill('QA Sample Worker');
  await page.getByLabel('Phone number', { exact: true }).fill('0249876540');
  await next(); await asks('What work do you do?');
  await page.goBack(); await page.getByLabel('Full name', { exact: true }).waitFor(); // the first address had no step in it
  await next(); await asks('What work do you do?');
  await page.getByRole('checkbox', { name: 'Cleaning', exact: true }).check();
  await next(); await asks('Where do you work?');
  await page.getByLabel('Your area', { exact: true }).selectOption('East Legon');
  await next(); await asks('Tell customers about your work');
  await page.getByLabel('Years of experience').fill('4');
  await page.getByLabel('About your work').fill('I offer careful home cleaning and reliable deep cleaning services.');
  await next(); await asks('What do you charge?');
  await page.getByLabel('Small job').fill('150');
  await page.getByLabel('Big job').fill('800');
  // Leaving half-way keeps the answers, the phone's Back button goes back one question, and no step can be jumped to early.
  await page.reload(); await asks('What do you charge?');
  assert.equal(await page.getByLabel('Big job').inputValue(), '800');
  await page.goBack(); await asks('Tell customers about your work');
  await page.goForward(); await asks('What do you charge?');
  await visit('/join?step=review'); await asks('What do you charge?');
  await next(); await asks('Do you have a certificate?');
  await next('Skip for now'); await asks('Where should we send your money?');
  await next(); await asks('Is everything right?');
  await page.getByRole('button', { name: 'Edit price', exact: true }).click(); await asks('What do you charge?');
  await page.getByLabel('Small job').fill('180');
  await next('Save'); await asks('Is everything right?');
  await page.getByText('GH₵ 180.00 to GH₵ 800.00 a job', { exact: true }).waitFor();
  await next('Finish');
  await page.waitForURL(base + '/work');
  const { session } = await (await page.request.get(base + '/api/session')).json();
  assert.equal(session.role, 'worker');
  await role('admin');
  await visit('/admin');
  await page.getByRole('heading', { name: 'Recent sign-ups', exact: true }).waitFor();
  await page.getByText('QA Sample Worker', { exact: true }).first().waitFor();
  await visit('/admin/signups');
  await page.getByRole('heading', { name: 'Sign-ups & accounts', exact: true }).waitFor();
  await page.getByText('QA Sample Worker', { exact: true }).first().waitFor();
  await visit('/admin/verifications');
  const application = page.locator('section').filter({ has: page.getByRole('heading', { name: 'QA Sample Worker', exact: true }) });
  await application.getByRole('button', { name: 'View verification record' }).click();
  await page.getByText('Skipped in the prototype', { exact: true }).waitFor();
  await visit('/workers/' + session.userId);
  await page.getByRole('heading', { name: 'QA Sample Worker', exact: true }).waitFor();
  console.log('PASS Worker registration, the prototype skipping the ID check, admin dashboard sign-ups & verification journey');

  await role('worker'); await visit('/work/profile');
  await page.getByLabel('About your work').fill('Updated tiling profile with bathroom and kitchen installation experience.');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.reload();
  assert.equal(await page.getByLabel('About your work').inputValue(), 'Updated tiling profile with bathroom and kitchen installation experience.');
  console.log('PASS Profile edits remain durable in the original local demo');

  const work = page.getByRole('region', { name: 'Photos of your work' });
  const shown = () => work.getByRole('button', { name: /^Remove photo/ }).count();
  const before = await shown();
  const shot = { mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3foAAAAASUVORK5CYII=', 'base64') };
  await work.locator('input[type="file"]').setInputFiles(Array.from({ length: 5 - before }, (_, i) => ({ ...shot, name: `job${i}.png` })));
  await work.getByText("That's all 5. Remove one to add another.").waitFor();
  await page.reload(); await work.getByText("That's all 5. Remove one to add another.").waitFor();
  await work.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove photo', exact: true }).click();
  await work.locator('input[type="file"]').waitFor({ state: 'attached' });
  assert.equal(await shown(), 4);
  console.log('PASS Worker portfolio in the local demo: up to 5 photos, kept after a reload, removable');

  // Verify standalone Nearby Professionals Map in main navigation bar, 2 km default radius enforcement, circular worker profile markers, dedicated search, details card, and booking flow
  await role('customer');
  await visit('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true }).click();
  await page.waitForURL(base + '/map');
  await page.getByRole('heading', { name: 'Nearby workers map', exact: true }).waitFor();

  const mapSection = page.getByRole('region', { name: 'Interactive nearby workers map' });
  await mapSection.waitFor({ state: 'visible' });
  assert.equal(await mapSection.getByLabel('Search radius').inputValue(), '2', 'Default discovery radius must be 2 km');

  // Without a Google Maps key (as here) the page draws its own built-in map.
  assert.equal(await mapSection.locator('[data-map-surface="vector"]').count(), 1, 'The built-in map is shown when Google Maps is not configured');
  const markerButtons = mapSection.locator('button[data-worker-marker]');
  await markerButtons.first().waitFor({ state: 'visible' });
  const markerCount = await markerButtons.count();
  // The three seeded professionals near East Legon, plus the applicants this test verified there earlier.
  for (const id of ['w_abena', 'w_kwame', 'w_yaw']) assert.equal(await mapSection.locator(`button[data-worker-marker="${id}"]`).count(), 1, `Expected a marker for ${id} within 2 km of East Legon`);
  assert.ok(markerCount >= 3 && markerCount <= 5, `Expected the 3 seeded markers plus this test's own applicants, found ${markerCount}`);
  for (let i = 0; i < markerCount; i++) {
    const dist = Number(await markerButtons.nth(i).getAttribute('data-worker-distance-km'));
    assert.ok(dist <= 2, `Worker marker distance ${dist} km exceeds 2 km radius`);
  }
  const markerHasCircularImg = await mapSection.locator('button[data-worker-marker="w_kwame"] img.rounded-full.object-cover').count();
  assert.equal(markerHasCircularImg, 1, 'Worker marker must use circular cropped profile picture');

  // Dedicated map search filters map markers dynamically within 2 km
  await page.locator('#map-search-input').fill('plumber');
  await mapSection.locator('button[data-worker-marker="w_abena"]').waitFor({ state: 'detached' });
  await mapSection.locator('button[data-worker-marker="w_yaw"]').waitFor({ state: 'visible' });
  assert.equal(await mapSection.locator('button[data-worker-marker]').count(), 1, 'Only matching plumber within 2 km should be shown');

  // Empty state when no matching professionals are within 2 km
  await page.locator('#map-search-input').fill('welder');
  await mapSection.locator('button[data-worker-marker="w_yaw"]').waitFor({ state: 'detached' });
  await mapSection.getByText('No available workers within 2 km').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Clear map search' }).click();
  await mapSection.locator('button[data-worker-marker="w_kwame"]').waitFor({ state: 'visible' });

  // Tapping a worker marker opens the compact worker details card and initiates booking
  await mapSection.locator('button[data-worker-marker="w_kwame"]').click();
  const workerDialog = mapSection.getByRole('dialog', { name: /Selected worker: Kwame Asante/ });
  await workerDialog.waitFor({ state: 'visible' });
  await workerDialog.getByRole('button', { name: 'Request service' }).click();
  await page.waitForURL(/\/book\/w_kwame\?service=tiling/);
  console.log('PASS Standalone Map navigation, 2 km radius enforcement, circular profile markers, map search, details card and booking flow');

  // Search: suggestions as you type, chosen with the keyboard; the context line; never a dead end;
  // the full-screen sheet on phones; and the searches admins see, kept without personal details.
  await visit('/');
  const need = page.locator('#home-need');
  await need.click();
  const suggestions = page.getByRole('listbox');
  await suggestions.getByRole('option', { name: /Leaking pipes/ }).waitFor();
  await need.fill('overgrown edges');
  await suggestions.getByRole('option', { name: /^Gardening and landscaping/ }).waitFor();
  assert.ok(await suggestions.getByRole('group', { name: 'Verified workers' }).getByRole('option').count() >= 1, 'Verified workers are suggested');
  await need.press('ArrowDown');
  assert.equal(await need.getAttribute('aria-activedescendant'), 'home-need-suggestions-0');
  await need.press('Enter');
  await page.waitForURL(/\/search\?q=overgrown\+edges&service=gardening/);
  await page.locator('.search-match-title').getByText(/^Showing gardeners for “overgrown edges”/).waitFor();
  await visit('/search?q=skimming&area=Kumasi+%E2%80%93+Asokwa');
  await page.getByRole('heading', { name: 'No painters in Kumasi – Asokwa yet.' }).waitFor();
  await page.waitForTimeout(1500); // the search settles and is counted
  await page.getByRole('button', { name: 'Expand to nearby areas in Kumasi' }).click();
  await page.locator('.pro-grid .pro-card').first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await visit('/search');
  await page.locator('#search-input').click();
  const sheet = page.getByRole('dialog', { name: /Describe the job/ });
  await sheet.waitFor();
  await page.locator('#search-input-sheet').fill('socket sparking');
  await sheet.getByRole('option', { name: /^Electrical services/ }).click();
  await page.waitForURL(/service=electrical/);
  assert.equal(await sheet.count(), 0, 'The sheet closes once a service is chosen');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await role('admin');
  await visit('/admin/insights');
  const demand = page.locator('#searches');
  await demand.getByRole('heading', { name: 'Where more workers are needed' }).waitFor();
  assert.ok(await demand.getByRole('list', { name: 'Searches with no workers' }).getByText('skimming', { exact: true }).isVisible(), 'The empty search shows where workers are needed');
  console.log('PASS Search suggestions by keyboard, the context line, recovery from no results, the phone sheet, and search demand for admins');

  const routes = {
    worker: ['/work', '/work/jobs', '/work/jobs/SS-10482', '/work/earnings', '/work/profile'],
    admin: ['/admin', '/admin/signups', '/admin/verifications', '/admin/payouts', '/admin/disputes', '/admin/disputes/SS-10455', '/admin/transactions', '/admin/settings'],
    customer: ['/', '/search', '/map', '/workers/w_kwame', '/book/w_kwame', '/jobs', '/join', '/login'],
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const [account, paths] of Object.entries(routes)) {
      await role(account);
      for (const path of paths) {
        await visit(path);
        assert.ok(await page.getByRole('heading', { level: 1 }).count(), `Missing heading: ${path}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Overflow ${path} at ${width}`);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log('PASS Existing routes render on desktop and mobile without page errors');
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: 'test-results/marketplace-failure.png', fullPage: true });
  console.error(error); process.exitCode = 1;
} finally {
  await browser?.close(); await app.close(); await rm(directory, { recursive: true, force: true });
}
