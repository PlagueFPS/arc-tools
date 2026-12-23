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
}
