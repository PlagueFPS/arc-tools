import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Reply, Session } from "./domain";

export const ConnectionMessage = UiSchema.TaggedEnum({
  ClickedCheckStatus: {},
  RequestedLeaveDialog: { open: Schema.Boolean },
  ClickedLeaveChannel: {},
  CompletedCheck: { reply: Reply },
  CompletedLeave: { reply: Reply },
});

export type ConnectionMessage = typeof ConnectionMessage.Type;

export const ConnectionModel = Schema.Struct({
  session: Session,
  /** The one request that may be in flight. */
  activity: Schema.Literals(["idle", "checking", "leaving"]),
  /** Whether the dialog that confirms leaving is open. */
  confirmingLeave: Schema.Boolean,
  leaveFailed: Schema.Boolean,
});

export type ConnectionModel = typeof ConnectionModel.Type;
