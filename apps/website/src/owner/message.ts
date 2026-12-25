import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Reply, Session } from "./domain";

export const OwnerMessage = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  ClickedRepair: {},
  ClickedSignOut: {},
  CompletedCheck: { reply: Reply },
  CompletedRepair: { reply: Reply },
  CompletedSignOut: { reply: Reply },
});

export type OwnerMessage = typeof OwnerMessage.Type;

export const OwnerModel = Schema.Struct({
  session: Session,
  /** The one request that may be in flight. */
  activity: Schema.Literals(["idle", "checking", "repairing", "signing-out"]),
  /** How the last action ended, until the next one starts. */
  outcome: Schema.Literals([
    "none",
    "repaired",
    "repair-failed",
    "sign-out-failed",
  ]),
});

export type OwnerModel = typeof OwnerModel.Type;
