import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Reply, Session } from "./domain";

export const ConnectionMessage = UiSchema.TaggedEnum({
  ClickedCheckStatus: {},
  ClickedLeaveChannel: {},
  CompletedCheck: { reply: Reply },
  CompletedLeave: { reply: Reply },
});

export type ConnectionMessage = typeof ConnectionMessage.Type;

export const ConnectionModel = Schema.Struct({
  session: Session,
  /** The one request that may be in flight. */
  activity: Schema.Literals(["idle", "checking", "leaving"]),
  leaveFailed: Schema.Boolean,
});

export type ConnectionModel = typeof ConnectionModel.Type;
