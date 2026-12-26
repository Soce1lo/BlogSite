// The production target permits anonymous reads. Live trial writes need both an
// explicit opt-in and a supplied token for the fixed synthetic repository.
import type { Target } from "../../publisher/protocol";
import { productionTarget, trialTarget } from "../../publisher/site/engagement";
import { createDelivery, createPublicReader } from "../../publisher/v2/delivery";
import { requireDelivery, targetMatches } from "../../publisher/v2/delivery-artifact";
import type { Delivery } from "../../publisher/v2/ports";

export async function createLiveTrialDelivery(config: {
  directory: string;
  target: Target;
  allowTrialPush: true;
  token: string;
}): Promise<Delivery> {
  requireDelivery(config.allowTrialPush === true, "LIVE_ACCEPTANCE_REQUIRES_OPT_IN");
  requireDelivery(targetMatches(config.target, trialTarget), "LIVE_ACCEPTANCE_TARGET_INVALID");
  return createDelivery(config);
}

export async function createLiveReadOnlyDelivery(config: { directory: string; target: Target }): Promise<Delivery> {
  requireDelivery(targetMatches(config.target, productionTarget), "LIVE_ACCEPTANCE_TARGET_INVALID");
  return createPublicReader(config);
}
