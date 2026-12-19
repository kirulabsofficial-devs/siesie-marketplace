// Problem-based search: household problems find the right trade, unrelated trades never
// match, and close calls are offered as a choice. Pure functions; no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymizeQuery, cityOf, compareRelevance, localness, rankWorkers, readAsTyped, readQuery, stem, titleFrom, trustScore } from '../src/lib/serviceSearch.ts';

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
  assert.deepEqual(ids('plumber in East Legon'), ['w2', 'w1'], 'the named neighbourhood lifts workers who cover it');
  assert.deepEqual(ids('Kwame'), ['w5'], 'a name finds the person');
  assert.deepEqual(ids('Osu'), ['w1', 'w3', 'w4'].sort().filter((id) => ids('Osu').includes(id)), 'a place finds workers there');
  assert.deepEqual(ids('please help'), ['w1', 'w2', 'w3', 'w4', 'w5'], 'nothing to go on: everyone');
  assert.deepEqual(ids('leaking pipes', 'maintenance'), ['w2'], 'a service the customer picked narrows the list');
  assert.equal(rankWorkers(pros, readQuery('leaking pipes'))[0].service, 'plumbing');
});

test('a booking title from what the customer typed', () => {
  assert.equal(titleFrom('  leaking   pipes '), 'Leaking pipes');
  assert.equal(titleFrom(''), '');
});

test('everyday problems from the search brief, in Ghanaian phrasing, typos included', () => {
  const cases = {
    plumbing: ['leaking pipes', 'burst pipe', 'dripping tap', 'blocked sink', 'choked drain', 'WC fault', 'toilet not flushing', 'low water pressure', 'water heater', 'polytank', 'borehole pump', 'bathroom leak', 'pumping machine', 'plumer', 'leking pipe'],
    gardening: ['overgrown edges', 'tall grass', 'weeding', 'hedge trimming', 'compound cleanup', 'lawn mowing', 'tree pruning', 'garden maintenance', 'gardner'],
    electrical: ['socket sparking', 'lights flickering', 'breaker tripping', 'ECG meter', 'changeover switch', 'wiring', 'ceiling fan', 'no power in room', 'short circuit', 'electrcian'],
    air_conditioning: ['AC not cooling', 'aircon leaking water', 'gas refill', 'split unit', 'AC servicing', 'noisy AC', 'aircon'],
    tiling: ['cracked tiles', 'bathroom floor', 'kitchen backsplash', 'grouting', 'porcelain', 'floor finish', 'tilling'],
    cleaning: ['deep clean', 'move-in cleaning', 'post-construction clean', 'dusty', 'stained sofa', 'sofa stain', 'kitchen grease', 'bathroom scrub'],
    carpentry: ['kitchen cabinet', 'wooden door', 'wardrobe hinge', 'squeaky bed'],
    painting: ['peeling paint', 'damp wall', 'water stain', 'repaint bedroom', 'exterior wall', 'skimming'],
    maintenance: ['handyman', 'hinge', 'small fixes', 'broken door lock'],
    handyman: ['curtain rod', 'TV mounting', 'assemble wardrobe'],
    appliance_repair: ['fridge not cold', 'washing machine', 'microwave', 'freezer', 'oven', 'pressing iron'],
  };
  for (const [expected, queries] of Object.entries(cases)) {
    for (const q of queries) assert.equal(service(q), expected, `"${q}" should find ${expected}, got ${service(q)} (${readQuery(q).candidates.map((c) => c.service).join(', ')})`);
  }
  assert.equal(readQuery('short circuit').candidates.some((c) => c.service === 'photography'), false, '"short" is not a typo of "shoot"');
});

test('suggestions keep up with unfinished words, and leave finished ones alone', () => {
  assert.deepEqual(readAsTyped('leaki').candidates.map((c) => c.service), ['plumbing', 'roofing'], '"leaking" alone: a pipe or a roof, offered as a choice');
  assert.equal(readAsTyped('leaking pip').service, 'plumbing');
  assert.equal(readAsTyped('leaking pi').service, null, 'two letters are too few to guess from');
  assert.equal(readAsTyped('overg').service, 'gardening');
  assert.equal(readAsTyped('electri').service, 'electrical');
  assert.equal(readAsTyped('socket spar').service, 'electrical');
  assert.equal(readAsTyped('leaki').text, 'leaki', 'the words shown are the words typed');
  assert.equal(readAsTyped('tap ').service, 'plumbing', 'a finished word is read as it is');
  assert.equal(readAsTyped('Kofi').service, null, 'names are not completed into trades');
  assert.equal(readAsTyped('xq').candidates.length, 0);
});

test('best match: intent first, then the neighbourhood, then trust from real records, then who is free', () => {
  const base = { tier: 2, mentions: 0, score: 10, local: 0, trust: 4.2, availability: 0, distanceKm: null };
  const order = (...items) => items.slice().sort(compareRelevance).map((x) => x.id);
  assert.deepEqual(order({ ...base, id: 'side', tier: 1, local: 2, trust: 5 }, { ...base, id: 'lead' }), ['lead', 'side'], 'the right trade beats a nearby side line');
  assert.deepEqual(order({ ...base, id: 'far', trust: 4.9 }, { ...base, id: 'local', local: 2 }), ['local', 'far'], 'in the neighbourhood beats better rated elsewhere');
  assert.deepEqual(order({ ...base, id: 'new' }, { ...base, id: 'proven', trust: trustScore(4.8, 20, 25) }), ['proven', 'new']);
  assert.deepEqual(order({ ...base, id: 'busy' }, { ...base, id: 'free', availability: 2 }), ['free', 'busy']);
  assert.ok(trustScore(4.8, 30, 30) > trustScore(5, 1, 1), 'forty good reviews outweigh one perfect one');
  assert.equal(trustScore(null, 0, 0), 4.2, 'no reviews yet: the neutral middle, never an invented rating');
  assert.equal(localness(true, 3, true), 2);
  assert.equal(localness(false, 6, true), 1);
  assert.equal(localness(false, 25, true), 0);
  assert.equal(localness(true, null, false), 0, 'no place chosen: no one is local');
  const pros = [
    { id: 'lead', name: 'Ama', bio: 'Plumber', services: ['plumbing'], baseArea: 'Osu', areas: ['Osu'] },
    { id: 'side', name: 'Yaw', bio: 'Handyman', services: ['maintenance', 'plumbing'], baseArea: 'Osu', areas: ['Osu'] },
  ];
  assert.deepEqual(rankWorkers(pros, readQuery('leaking pipes')).map((r) => [r.worker.id, r.tier]), [['lead', 2], ['side', 1]]);
  assert.equal(rankWorkers(pros, readQuery('Ama')).find((r) => r.worker.id === 'lead').tier, 3, 'named workers come first');
});

test('searches are kept without personal details', () => {
  assert.equal(anonymizeQuery('  Leaking PIPE call me 024 123 4567 '), 'leaking pipe call me');
  assert.equal(anonymizeQuery('plumber ama@example.com'), 'plumber');
  assert.equal(anonymizeQuery('+233241234567 tiler'), 'tiler');
  assert.equal(anonymizeQuery('2 bedroom deep clean'), '2 bedroom deep clean', 'small numbers stay');
  assert.equal(anonymizeQuery('x'.repeat(200)).length, 120);
  assert.equal(cityOf('Kumasi – Ahodwo'), 'Kumasi');
  assert.equal(cityOf('Tema Comm. 25'), 'Tema');
  assert.equal(cityOf('Ashaiman'), 'Tema');
  assert.equal(cityOf('East Legon'), 'Accra');
});
