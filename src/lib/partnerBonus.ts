import { commissionOn, round2 } from "./format";

/**
 * What Siesie keeps from this much of a worker's finished jobs: its commission, less the partner's
 * share of it. A partner's one-time bonus has to fit inside it, so it never comes out of a worker's
 * pay and inventing jobs to collect it can't pay. The database checks the same thing (check_partner_bonus).
 */
export function siesieKeeps(jobs: number, commissionPct: number, sharePct: number) {
  const { commission } = commissionOn(jobs, commissionPct);
  return round2(commission - round2(commission * sharePct / 100));
}
