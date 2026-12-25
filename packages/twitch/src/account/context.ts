import { TwitchProvider } from "../provider.js";
import type { ChannelRules } from "./channels.js";
import type { AccountConfig } from "./config.js";
import type { ChannelGates } from "./gates.js";
import { AccountStore } from "./state.js";

/** What every account operation works with. */
export interface AccountContext {
  readonly config: AccountConfig;
  readonly store: typeof AccountStore.Service;
  readonly provider: typeof TwitchProvider.Service;
  readonly rules: ChannelRules;
  readonly gates: ChannelGates;
  /**
   * Installations where the sender was last seen as a moderator or VIP. Kept
   * only in memory: after a restart they send at the standard allowance until
   * the sender's next message shows its badges again.
   */
  readonly elevated: Set<string>;
}
