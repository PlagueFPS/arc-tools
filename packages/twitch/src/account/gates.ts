import { Effect, Semaphore, Array as Arr } from "effect";

/** Serializes work on each channel, so two operations never race on one broadcaster. */
export const channelGates = () => {
  const gates = new Map<string, { lock: Semaphore.Semaphore; users: number }>();

  const gated = Effect.fnUntraced(function* <A, E, R>(
    id: string,
    operation: Effect.Effect<A, E, R>,
  ) {
    let gate = gates.get(id);

    if (!gate) {
      gate = { lock: yield* Semaphore.make(1), users: 0 };
      gates.set(id, gate);
    }

    const entry = gate;
    entry.users++;

    return yield* operation.pipe(
      (effect) => entry.lock.withPermit(effect),
      Effect.ensuring(
        Effect.sync(() => {
          entry.users--;

          if (entry.users === 0) gates.delete(id);
        }),
      ),
    );
  });

  const gatedChannels = <A, E, R>(
    ids: readonly string[],
    operation: Effect.Effect<A, E, R>,
  ) =>
    Arr.reduceRight(Arr.dedupe(ids).sort(), operation, (next, id) =>
      gated(id, next),
    );

  return { gated, gatedChannels };
};

export type ChannelGates = ReturnType<typeof channelGates>;
