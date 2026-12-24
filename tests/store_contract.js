async () => {
  const s = await import('/src/data/store.ts');
  const passed = [];
  function assert(value, message) { if (!value) throw new Error(message); }
  async function fails(action, message) {
    const before = JSON.stringify(s.getDb());
    let threw = false;
    try { await action(); } catch { threw = true; }
    assert(threw, message);
    assert(JSON.stringify(s.getDb()) === before, `Rejected action mutated state: ${message}`);
  }
  const actor = (role, id) => s.signIn(role, id ?? ({ customer: 'c_ama', worker: 'w_kwame', admin: 'a_adjoa' })[role]);
  const tomorrow = new Date(Date.now() + 86400_000).toISOString();
  const input = { customerId: 'c_ama', workerId: 'w_kwame', service: 'tiling', title: 'Contract test tiling', scope: 'Install tiles on the kitchen wall and finish the grout.', address: 'East Legon, sample house', area: 'East Legon', preferredDate: tomorrow, photos: [] };
  const job = (id) => s.getDb().jobs.find((j) => j.id === id);
  let reference = 0;
  function payment(id, amount = 1000) { s.recordPayment(id, { reference: `test-pay-${++reference}`, amount, channel: 'momo', network: 'mtn', payer: '024 *** 456' }); }
  async function paidJob() {
    await actor('customer'); const id = s.requestBooking(input);
    await actor('worker'); s.acceptRequest(id, 1000, tomorrow, 'Labour included.');
    await actor('customer'); payment(id); return id;
  }

  s.resetDemo();
  await actor('customer');
  await fails(() => s.requestBooking({ ...input, workerId: 'missing' }), 'Unknown worker accepted');
  await fails(() => s.requestBooking({ ...input, area: 'Unknown town' }), 'Unsupported area accepted');
  await fails(() => s.requestBooking({ ...input, customerId: 'c_kojo' }), 'Customer impersonation accepted');
  await fails(() => s.requestBooking({ ...input, preferredDate: '2000-01-01' }), 'Past booking date accepted');
  const id = s.requestBooking(input);
  await fails(() => s.acceptRequest(id, 1000, tomorrow, ''), 'Customer accepted worker request');
  await actor('worker', 'w_yaw');
  await fails(() => s.acceptRequest(id, 1000, tomorrow, ''), 'Another worker accepted the request');
  await actor('worker');
  for (const amount of [NaN, Infinity, 0, -1, 0.001, 1_000_001]) await fails(() => s.acceptRequest(id, amount, tomorrow, ''), `Invalid price ${amount}`);
  await fails(() => s.acceptRequest(id, 1000, 'not-a-date', ''), 'Invalid quote date accepted');
  const originalPct = s.getDb().settings.commissionPct;
  s.acceptRequest(id, 1000, tomorrow, 'Includes labour.');
  await actor('admin'); s.updateSettings({ commissionPct: 20, confirmWindowHours: 72 });
  await actor('customer');
  await fails(() => payment(id, 999), 'Mismatched payment accepted');
  payment(id);
  await fails(() => payment(id), 'Duplicate job payment accepted');
  await fails(() => s.confirmCompletion(id), 'Customer confirmed before worker completion');
  await actor('admin'); await fails(() => s.releasePayout(id, 'early-transfer'), 'Early payout released');
  await actor('worker'); s.markComplete(id, 'Finished and cleaned the site.', []);
  const deadline = job(id).confirmBy;
  await actor('admin'); s.updateSettings({ commissionPct: 25, confirmWindowHours: 24 });
  assert(job(id).confirmBy === deadline, 'Existing inspection deadline changed');
  await actor('customer'); s.confirmCompletion(id);
  assert(job(id).payout.commission === 1000 * originalPct / 100, 'Agreed fee changed after settings update');
  assert(job(id).payout.net + job(id).payout.commission === 1000, 'Payout did not reconcile');
  await fails(() => s.releasePayout(id, 'transfer-1'), 'Customer could release admin payout');
  await fails(() => s.leaveReview(id, 'customer', 6, ''), 'Invalid star rating accepted');
  s.leaveReview(id, 'customer', 5, 'Good work.');
  await fails(() => s.leaveReview(id, 'customer', 5, ''), 'Duplicate review accepted');
  await actor('admin'); s.releasePayout(id, 'transfer-1');
  await fails(() => s.releasePayout(id, 'transfer-2'), 'Payout sent twice');
  assert(job(id).status === 'closed', 'Paid job not closed');
  passed.push('Ownership, invalid amounts/dates, payment matching, release ordering, duplicate payout/review rejection');
  passed.push('Commission snapshot and existing inspection deadline survive settings changes');

  const disputeId = await paidJob();
  s.openDispute(disputeId, 'poor_quality', 'The tiles are loose and the grout is incomplete.', []);
  await actor('worker'); s.respondToDispute(disputeId, 'I can return to repair the remaining tiles.', []);
  await actor('admin');
  await fails(() => s.releasePayout(disputeId, 'blocked-transfer'), 'Disputed funds released through normal queue');
  await fails(() => s.resolveDispute(disputeId, NaN, 'Decision based on inspection.', ''), 'NaN split accepted');
  await fails(() => s.resolveDispute(disputeId, 1001, 'Decision based on inspection.', ''), 'Over-allocation accepted');
  await fails(() => s.resolveDispute(disputeId, 700, 'short', 't2'), 'Missing decision reason accepted');
  s.resolveDispute(disputeId, 700, 'Refund the unfinished portion, pay for completed tiling.', 'split-transfer');
  assert(job(disputeId).payout.net + job(disputeId).payout.commission + job(disputeId).refund.amount === 1000, 'Split did not conserve funds');
  assert(s.escrowState(job(disputeId)) === 'split', 'Split not displayed');
  await fails(() => s.resolveDispute(disputeId, 700, 'Repeat the earlier decision.', 't3'), 'Dispute resolved twice');
  passed.push('Dispute freeze, worker response, split reconciliation and repeat-resolution rejection');

  for (const [amount, expected] of [[0, 'refunded'], [1000, 'released']]) {
    const j = await paidJob();
    s.openDispute(j, 'unfinished', 'A decision is needed after inspecting the work.', []);
    await actor('admin');
    s.resolveDispute(j, amount, 'Inspected the evidence and recorded the agreed outcome.', `outcome-${amount}`);
    assert(s.escrowState(job(j)) === expected, `Incorrect ${expected} outcome`);
    assert((job(j).payout?.net ?? 0) + (job(j).payout?.commission ?? 0) + (job(j).refund?.amount ?? 0) === 1000, 'Resolution lost funds');
  }
  passed.push('Full-refund and full-release outcomes reconcile');

  const due = await paidJob(); await actor('worker'); s.markComplete(due, 'Complete.', []);
  const frozen = await paidJob(); s.openDispute(frozen, 'unfinished', 'The work is incomplete, please investigate.', []);
  const originalNow = Date.now;
  try { Date.now = () => originalNow() + 200 * 3600_000; s.sweepExpiredWindows(); }
  finally { Date.now = originalNow; }
  assert(job(due).status === 'confirmed' && job(due).payout.status === 'queued', 'Expired work not queued');
  assert(job(frozen).status === 'disputed' && !job(frozen).payout, 'Sweep released disputed funds');
  const events = job(due).events.length;
  s.sweepExpiredWindows(); assert(job(due).events.length === events, 'Sweep queued duplicate payout');
  passed.push('Inspection expiry queues once and leaves disputed funds frozen');

  await actor('admin');
  for (const settings of [{ commissionPct: NaN, confirmWindowHours: 48 }, { commissionPct: 31, confirmWindowHours: 48 }, { commissionPct: 12, confirmWindowHours: 0 }, { commissionPct: 12, confirmWindowHours: 24.5 }]) await fails(() => s.updateSettings(settings), 'Invalid settings accepted');
  const pending = s.getDb().workers.find((w) => w.verification === 'pending');
  if (pending && !pending.ghanaCard?.frontPhoto) await fails(() => s.reviewVerification(pending.id, true, ''), 'Applicant approved without documents');
  const profile = structuredClone(s.getDb().workers.find((w) => w.id === 'w_kwame'));
  const registration = { ...profile, phone: '024' + String(Date.now()).slice(-7), name: 'Test Applicant', serviceRadiusKm: 15, serviceCenter: { lat: 5.635291, lng: -0.159482 }, ghanaCardNumber: 'GHA-777666555-0', payout: { ...profile.payout, number: '024' + String(Date.now()).slice(-7) }, frontPhoto: 'data:image/png;base64,test', selfie: 'data:image/png;base64,test' };
  await fails(() => s.registerWorker({ ...registration, phone: profile.phone }), 'Duplicate phone registered');
  if (profile.ghanaCard?.number) await fails(() => s.registerWorker({ ...registration, ghanaCardNumber: profile.ghanaCard.number.toLowerCase().replace(/-/g, ' ') }), 'Duplicate Ghana Card registered');
  if (profile.payout?.number) await fails(() => s.registerWorker({ ...registration, payout: { ...profile.payout } }), 'Duplicate payout registered');
  await fails(() => s.registerWorker({ ...registration, serviceRadiusKm: 150 }), 'Out-of-bounds operating radius accepted');
  const newId = await s.registerWorker(registration);
  const createdWorker = s.getDb().workers.find((w) => w.id === newId);
  assert(createdWorker.verification === 'verified' && createdWorker.ghanaCard?.provider === 'siesie', 'The prototype skips the ID check and verifies a new worker');
  assert(createdWorker.ghanaCard?.number === 'GHA-777666555-0', 'Worker Ghana Card number not formatted cleanly');
  assert(createdWorker.serviceCenter.lat === 5.64 && createdWorker.serviceCenter.lng === -0.16, 'Worker GPS coordinates not coarsened');
  await fails(() => s.updateWorker('w_kwame', { bio: 'Trying to change another worker profile.' }), 'Another worker profile updated');
  await fails(() => s.updateWorker(newId, { pricing: { mode: 'quote', from: 500, to: 50, unit: 'per job' } }), 'Reversed price range accepted');
  if (profile.payout?.number) await fails(() => s.updateWorker(newId, { payout: { ...profile.payout } }), 'Duplicate payout updated');
  await actor('admin'); s.reviewVerification(pending.id, false, 'Please provide a clearer identity photo.');
  const sentBack = s.getDb().workers.find((w) => w.id === pending.id).ghanaCard;
  assert(!sentBack?.frontPhoto && !sentBack?.selfie, 'Sending a check back keeps no ID photos');
  await actor('worker', pending.id);
  // Siesie's ID check: a photo of the ID, a selfie and both head turns from the face check.
  const faceCheck = { method: 'camera', frames: ['data:image/png;base64,left', 'data:image/png;base64,right'], challenges: ['turn_left', 'blink', 'turn_right'], seconds: 19 };
  const ownNumber = /^GHA-\d{9}-\d$/.test(pending.ghanaCard?.number || '') ? pending.ghanaCard.number : 'GHA-610238847-7';
  const idCheck = { docKind: 'ghana_card', number: ownNumber, frontPhoto: 'data:image/png;base64,front', selfie: 'data:image/png;base64,selfie', liveness: faceCheck };
  if (profile.ghanaCard?.number) await fails(() => s.submitIdentityCheck(pending.id, { ...idCheck, number: profile.ghanaCard.number.toLowerCase() }), 'Duplicate Ghana Card resubmitted');
  await fails(() => s.submitIdentityCheck(pending.id, { ...idCheck, frontPhoto: undefined }), 'ID check sent without a photo of the ID');
  await s.submitIdentityCheck(pending.id, idCheck);
  await fails(() => s.submitIdentityCheck(pending.id, idCheck), 'ID check sent twice');
  const sent = s.getDb().workers.find((w) => w.id === pending.id).ghanaCard;
  assert(sent.provider === 'siesie' && sent.livenessFrames?.length === 2 && sent.liveness?.method === 'camera', 'The face check is kept with the submission');
  await actor('admin'); s.reviewVerification(pending.id, true, 'Identity documents reviewed.');
  const decided = s.getDb().workers.find((w) => w.id === pending.id);
  assert(decided.verification === 'verified', 'Verification did not complete');
  assert(!decided.ghanaCard.frontPhoto && !decided.ghanaCard.selfie && !decided.ghanaCard.livenessFrames && decided.ghanaCard.imagesDeletedAt, 'The ID photos are forgotten once an admin decides');
  assert(decided.ghanaCard.provider === 'siesie', 'Approval keeps the Siesie ID check as the provider');
  await actor('customer');
  s.updateCustomerLocation('c_ama', { area: 'Spintex', lat: 5.6295, lng: -0.1014 });
  assert(s.getDb().customers.find((c) => c.id === 'c_ama').location?.lat === 5.6295, 'Customer location not persisted');
  const eastLegon = { lat: 5.6358, lng: -0.1558 };
  const within2km = s.queryNearbyWorkers(s.getDb(), { center: eastLegon });
  // The applicant verified a few lines up registered 0.6 km from East Legon, so they are a correct fourth result.
  const seeded = within2km.filter((r) => r.w.id !== newId).map((r) => r.w.id).sort().join(',');
  assert(seeded === 'w_abena,w_kwame,w_yaw' && within2km.every((r) => r.distanceKm <= 2), 'Default 2 km query must only return workers within 2 km');
  assert(within2km.some((r) => r.w.id === newId), 'A newly verified worker nearby must appear in the nearby query');
  assert(!s.queryNearbyWorkers(s.getDb(), { center: eastLegon, radiusKm: 0.5 }).some((r) => r.distanceKm > 0.5), 'A smaller radius must be enforced as strictly');
  const plumbers2km = s.queryNearbyWorkers(s.getDb(), { center: eastLegon, query: 'plumber' });
  assert(plumbers2km.length === 1 && plumbers2km[0].w.id === 'w_yaw' && plumbers2km[0].distanceKm <= 2, '2 km plumber query must return only nearby plumber');
  await actor('worker', 'w_kwame');
  s.updateWorkerLiveStatus('w_kwame', { availableNow: false, locationSharing: false });
  assert(s.getDb().workers.find((w) => w.id === 'w_kwame').availableNow === false, 'Worker availability toggle not persisted');
  assert(s.getDb().workers.find((w) => w.id === 'w_kwame').locationSharing === false, 'Worker location sharing toggle not persisted');
  assert(!s.queryNearbyWorkers(s.getDb(), { center: eastLegon }).some((r) => r.w.id === 'w_kwame'), 'Offline worker must be excluded from nearby map query');
  s.updateWorkerLiveStatus('w_kwame', { availableNow: true, locationSharing: true, serviceCenter: { lat: 5.6311, lng: -0.1514 } });
  assert(s.getDb().workers.find((w) => w.id === 'w_kwame').availableNow === true, 'Worker availability restore failed');
  assert(s.getDb().workers.find((w) => w.id === 'w_kwame').serviceCenter?.lat === 5.63, 'Worker live GPS center not coarsened');
  assert(s.queryNearbyWorkers(s.getDb(), { center: eastLegon }).some((r) => r.w.id === 'w_kwame'), 'Online worker restored to nearby map query');
  await actor('customer');
  passed.push('Settings bounds, registration validation, geolocation coarsening, profile ownership and verification/resubmission cycle');
  const saved = JSON.parse(localStorage.getItem('siesie.db'));
  assert(saved.jobs.find((j) => j.id === id).payout.reference === 'transfer-1', 'Payout not persisted');
  passed.push('Local persistence of completed payout records');
  s.resetDemo();
  await actor('customer');
  return passed;
}
