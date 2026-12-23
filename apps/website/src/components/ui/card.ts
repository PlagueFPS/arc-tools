import type { Html } from "effect/ui/html";

import { cn } from "@/lib/utils";

const cardClass =
  "ring-foreground/10 bg-card text-card-foreground gap-(--card-spacing) overflow-hidden rounded-xl py-(--card-spacing) text-sm ring-1 [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl group/card flex flex-col";

/** A card surface. Chain children onto it. */
export const Card = <M>(
  h: Html.H<M>,
  options: Readonly<{ className?: string }> = {},
) =>
  h.div
    .attr("data-slot", "card")
    .attr("data-size", "default")
    .class(cn(cardClass, options.className));
