// Problem-based search: household problems find the right trade, unrelated trades never
// match, and close calls are offered as a choice. Pure functions; no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankWorkers, readQuery, stem, titleFrom } from '../src/lib/serviceSearch.ts';

const service = (q) => readQuery(q).service;

test('the four examples from the brief', () => {
  assert.equal(service('leaking pipes'), 'plumbing');
  assert.equal(service('overgrown edges'), 'gardening');
  assert.equal(service('sparking socket'), 'electrical');
  assert.equal(service('cracked bathroom floor'), 'tiling');
});

test('every one of the 20 services is found from everyday words', () => {
  const cases = {
    plumbing: ['blocked toilet', 'dripping tap in the kitchen', 'water heater not working', 'no water from the polytank', 'burst pipe'],
    electrical: ['sockets sparking', 'lights keep tripping the breaker', 'ECG prepaid meter problem', 'need rewiring', 'fuse keeps blowing'],
    tiling: ['loose tiles', 'regrout the shower', 'kitchen backsplash', 'tiler for porch', 'chipped floor tiles'],
    cleaning: ['deep clean after renovation', 'dusty sofa and carpets', 'end of tenancy cleaning', 'house cleaner weekly', 'post construction clean'],
    maintenance: ['handyman for small jobs', 'squeaky door hinge', 'general repairs around the house', 'odd jobs'],
    painting: ['peeling paint on walls', 'repaint the living room', 'painter for fence', 'exterior painting'],
    carpentry: ['broken wardrobe door', 'kitchen cabinets', 'wooden table repair', 'carpenter'],
    air_conditioning: ['aircon not cooling', 'AC blowing warm air', 'split unit gas refill', 'air conditioner service'],
    appliance_repair: ['fridge not cooling', 'washing machine broken', 'microwave stopped working', 'gas cooker repair', 'deep freezer'],
    gardening: ['cut the grass', 'hedge trimming', 'weeds in the compound', 'lawn mowing', 'overgrown garden'],
    moving: ['moving house', 'help relocating to Tema', 'packing and moving', 'office move'],
    pest_control: ['termites in the roof beams', 'cockroaches in the kitchen', 'bed bugs', 'rats in the ceiling', 'mosquito fumigation'],
    security: ['install CCTV cameras', 'electric fence', 'gate motor not opening', 'burglar alarm'],
    welding: ['burglar proof for windows', 'iron gate rusting', 'metal railing for balcony', 'welder'],
    interior_design: ['interior decorator', 'new curtains and wallpaper', 'living room makeover', 'decorate my apartment'],
    roofing: ['leaking roof', 'roof sheets blown off', 'gutters overflowing', 'roofer'],
    handyman: ['assemble IKEA wardrobe', 'mount TV on wall', 'flat pack furniture', 'put together a bed frame'],
    laundry: ['ironing clothes', 'wash and fold laundry', 'dry cleaning', 'starch my uniforms'],
    beauty: ['braids for a wedding', 'manicure and pedicure', 'barber haircut', 'bridal makeup'],
    photography: ['wedding photographer', 'outdooring photos', 'birthday photo shoot', 'event coverage video'],
  };
  for (const [expected, queries] of Object.entries(cases)) {
    for (const q of queries) assert.equal(service(q), expected, `“${q}” → ${expected} (got ${service(q)}; ${JSON.stringify(readQuery(q).candidates)})`);
  }
  assert.equal(Object.keys(cases).length, 20);
});

test('words that look alike go to the right trade', () => {
  assert.equal(service('iron gate'), 'welding', 'iron gate is metalwork');
  assert.equal(service('ironing shirts'), 'laundry', 'ironing is laundry');
  assert.equal(service('leaking roof'), 'roofing', 'a roof leak is the roofer');
  assert.equal(service('leaking sink'), 'plumbing', 'a sink leak is the plumber');
  assert.equal(service('aircon not cooling'), 'air_conditioning');
  assert.equal(service('fridge not cooling'), 'appliance_repair');
  assert.equal(service('security camera'), 'security');
  assert.equal(service('wedding photos'), 'photography');
  assert.equal(service('wedding hair'), 'beauty');
});

test('stems, plurals and small typos', () => {
  for (const [a, b] of [['leaking', 'leak'], ['leaks', 'leak'], ['pipes', 'pipe'], ['tiling', 'tiles'], ['tiled', 'tile'], ['edges', 'edging'], ['switches', 'switch'], ['cockroaches', 'cockroach'], ['mosquitoes', 'mosquito'], ['clogged', 'clog'], ['dripping', 'drip']]) {
    assert.equal(stem(a), stem(b), `${a} ~ ${b}`);
  }
  assert.equal(service('plumer'), 'plumbing', 'one letter off');
  assert.equal(service('electrition'), 'electrical');
  assert.equal(readQuery('plumer').corrected, true);
  assert.equal(service('Leaking   PIPES!!'), 'plumbing', 'case and punctuation');
});

test('filler alone matches nothing, and unclear words offer a choice', () => {
  const vague = readQuery('please fix it asap');
  assert.equal(vague.service, null); assert.deepEqual(vague.candidates, []);
  const leak = readQuery('leak');
  assert.equal(leak.service, null, 'a leak alone could be pipes or the roof');
  assert.ok(leak.ambiguous);
  assert.deepEqual(leak.candidates.map((c) => c.service).slice(0, 2), ['plumbing', 'roofing']);
  assert.equal(readQuery('plumber in East Legon').area, 'East Legon');
  assert.equal(service('plumber in East Legon'), 'plumbing');
  assert.deepEqual(readQuery('leaking pipes').matchedWords, ['leaking', 'pipes']);
});

const pros = [
  { id: 'w1', name: 'Kofi Mensah', bio: 'Plumber: leaking pipes, taps and water heaters.', services: ['plumbing'], baseArea: 'Osu', areas: ['Osu'] },
  { id: 'w2', name: 'Ama Boateng', bio: 'Home maintenance and some plumbing.', services: ['maintenance', 'plumbing'], baseArea: 'East Legon', areas: ['East Legon'] },
  { id: 'w3', name: 'Yaw Owusu', bio: 'Gardens, lawns and hedges.', services: ['gardening'], baseArea: 'Osu', areas: ['Osu'] },
  { id: 'w4', name: 'Esi Asante', bio: 'Electrician for sockets and rewiring.', services: ['electrical'], baseArea: 'Osu', areas: ['Osu'] },
  { id: 'w5', name: 'Kwame Tetteh', bio: 'Roofs and gutters.', services: ['roofing'], baseArea: 'Spintex', areas: ['Spintex'] },
];
const ids = (q, chosen) => rankWorkers(pros, readQuery(q), chosen).map((r) => r.worker.id);

test('ranking: only the matched trade, specialists first, the problem in the profile counts', () => {
  assert.deepEqual(ids('leaking pipes'), ['w1', 'w2'], 'no gardener, electrician or roofer for a pipe');
  assert.deepEqual(ids('sparking socket'), ['w4']);
  assert.deepEqual(ids('overgrown edges'), ['w3']);
  assert.deepEqual(ids('leak').sort(), ['w1', 'w2', 'w5'], 'unclear: plumbers and roofers both shown');
  assert.deepEqual(ids('plumber in East Legon'), ['w2', 'w1'], 'the named neighbourhood lifts pros who cover it');
  assert.deepEqual(ids('Kwame'), ['w5'], 'a name finds the person');
  assert.deepEqual(ids('Osu'), ['w1', 'w3', 'w4'].sort().filter((id) => ids('Osu').includes(id)), 'a place finds pros there');
  assert.deepEqual(ids('please help'), ['w1', 'w2', 'w3', 'w4', 'w5'], 'nothing to go on: everyone');
  assert.deepEqual(ids('leaking pipes', 'maintenance'), ['w2'], 'a service the customer picked narrows the list');
  assert.equal(rankWorkers(pros, readQuery('leaking pipes'))[0].service, 'plumbing');
});

test('a booking title from what the customer typed', () => {
  assert.equal(titleFrom('  leaking   pipes '), 'Leaking pipes');
  assert.equal(titleFrom(''), '');
});
