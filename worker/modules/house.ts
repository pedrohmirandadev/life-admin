// House: down-payment plan, FGTS and the financing simulator (SAC / Price).
// Architect stub — house-builder implements per CONTRACTS.md "House v2".

import type { Router } from '../core/router.ts';
import type { NudgeProvider } from '../core/nudges.ts';

export function register(router: Router): void {
  void router;
}

/** House nudges, e.g. "Update your FGTS balance" once a month. */
export const nudgeProvider: NudgeProvider = {
  module: 'house',
  async listNudges() { return []; },
};
