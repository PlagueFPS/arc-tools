import { Effect, Number as Num, Option, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

/** Degrees between two stops. `styles.css` draws ten ticks to each. */
export const stopAngle = 14;

/** Movement under this many pixels is a click on a stop. */
const dragThreshold = 6;

/** How far a flick carries on, in milliseconds of its release speed. */
const flickMs = 140;

/** How much of a turn past either end the dial follows. */
const endFriction = 0.3;

interface Turn {
  readonly pointerId: number;
  readonly startX: number;
  readonly startAngle: number;
  angle: number;
  at: number;
  speed: number;
  dragging: boolean;
}

/** The stop a released dial comes to rest on. */
export const restingStop = (options: {
  readonly index: number;
  readonly turned: number;
  readonly speed: number;
  readonly count: number;
}) =>
  Num.clamp({ minimum: 0, maximum: options.count - 1 })(
    Math.round(
      options.index - (options.turned + options.speed * flickMs) / stopAngle,
    ),
  );

/** Follows the pointer one to one, except past the first and last stops. */
export const followed = (options: {
  readonly index: number;
  readonly turned: number;
  readonly count: number;
}) => {
  const most = options.index * stopAngle;
  const least = (options.index - (options.count - 1)) * stopAngle;

  if (options.turned > most)
    return most + (options.turned - most) * endFriction;

  if (options.turned < least)
    return least + (options.turned - least) * endFriction;

  return options.turned;
};

/**
 * Turns the dial with a drag or a flick and reports the stop it rests on.
 * Movement goes straight to `--drag`, so following the finger never renders.
 */
export const TurnDial = Mount.makeStream(
  "TurnDial",
  { args: { index: Schema.Int, count: Schema.Int } },
  (node: HTMLElement, args, changes) =>
    Stream.callback<number>(
      Effect.fnUntraced(function* (queue) {
        let current = args;
        let turn = Option.none<Turn>();

        // The disc is square around its axis, so its box stays centered
        // there however far it has turned.
        const angleAt = (event: PointerEvent) => {
          const box = node.getBoundingClientRect();

          return (
            (Math.atan2(
              event.clientX - (box.left + box.width / 2),
              box.top + box.height / 2 - event.clientY,
            ) *
              180) /
            Math.PI
          );
        };

        const rest = () => {
          node.style.removeProperty("--drag");
          node.removeAttribute("data-turning");
        };

        const press = (event: PointerEvent) => {
          if (event.button !== 0 || !event.isPrimary) return;
          const angle = angleAt(event);

          turn = Option.some({
            pointerId: event.pointerId,
            startX: event.clientX,
            startAngle: angle,
            angle,
            at: event.timeStamp,
            speed: 0,
            dragging: false,
          });
        };

        const move = (event: PointerEvent) => {
          if (Option.isNone(turn)) return;
          const held = turn.value;

          if (event.pointerId !== held.pointerId) return;

          if (!held.dragging) {
            if (Math.abs(event.clientX - held.startX) < dragThreshold) return;
            held.dragging = true;
            // The rest of the press, its click included, now goes to the
            // disc, so letting go over a stop does not select it.
            node.setPointerCapture(event.pointerId);
            node.setAttribute("data-turning", "");
          }

          const angle = angleAt(event);
          const elapsed = Math.max(event.timeStamp - held.at, 1);

          held.speed = (angle - held.angle) / elapsed;
          held.angle = angle;
          held.at = event.timeStamp;

          node.style.setProperty(
            "--drag",
            `${followed({ ...current, turned: angle - held.startAngle })}deg`,
          );
        };

        const release = (event: PointerEvent) => {
          if (Option.isNone(turn) || turn.value.pointerId !== event.pointerId)
            return;
          const held = turn.value;
          turn = Option.none();

          if (!held.dragging) return;
          const paused = event.timeStamp - held.at > 80;

          const index =
            event.type === "pointercancel"
              ? current.index
              : restingStop({
                  ...current,
                  turned: held.angle - held.startAngle,
                  speed: paused ? 0 : held.speed,
                });

          // A new stop arrives through `changes`, so the drag and the new
          // angle swap in one frame and the dial never springs back first.
          if (index === current.index) rest();
          else Queue.offerUnsafe(queue, index);
        };

        // Pressing a stop would focus it, which selects it before a drag
        // could start. Its click still selects it.
        const keepFocus = (event: MouseEvent) => event.preventDefault();

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const controller = new AbortController();
            const { signal } = controller;

            node.addEventListener("mousedown", keepFocus, { signal });
            node.addEventListener("pointerdown", press, { signal });
            node.addEventListener("pointermove", move, { signal });
            node.addEventListener("pointerup", release, { signal });
            node.addEventListener("pointercancel", release, { signal });

            return controller;
          }),
          (controller) =>
            Effect.sync(() => {
              controller.abort();
              rest();
            }),
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            current = next;
            rest();
          }),
        ).pipe(Effect.forkScoped);
      }),
    ),
);
