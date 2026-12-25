// An acceptance run may only publish to the synthetic site. Keep the real
// production check read-only regardless of local installation configuration.
import type { Target } from "../../publisher/protocol";
import { requireDelivery } from "../../publisher/v2/delivery-artifact";
import { createLoginDelivery } from "../../publisher/v2/login";
import type { Delivery } from "../../publisher/v2/ports";

export function createLiveTrialDelivery(config: { directory: string; target: Target; allowTrialPush: true }): Promise<Delivery> {
  requireDelivery(config.allowTrialPush === true, "LIVE_ACCEPTANCE_REQUIRES_OPT_IN");
  return createLoginDelivery(config, "trialPush");
}

export function createLiveReadOnlyDelivery(config: { directory: string; target: Target }): Promise<Delivery> {
  return createLoginDelivery(config, "readOnly");
}
