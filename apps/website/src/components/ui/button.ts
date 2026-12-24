import { cva, type VariantProps } from "cva";
import type { Html } from "effect/ui/html";
import { Button as KitButton, type ButtonProps } from "effect/ui/kit";
import type { ButtonElement } from "effect/ui/kit/Button";

export const buttonVariants = cva({
  base: "inline-flex min-h-12 shrink-0 items-center justify-center gap-2.5 rounded-full px-6 text-base font-semibold whitespace-nowrap transition-[scale,background-color,opacity] duration-150 ease-out select-none active:scale-[.97] data-disabled:opacity-55 data-disabled:active:scale-100",
  variants: {
    variant: {
      /** The one thing to do next, on the sky. */
      primary:
        "bg-foreground text-background hover-fine:bg-[color-mix(in_srgb,var(--foreground)_86%,var(--background))]",
      secondary:
        "bg-[color-mix(in_srgb,var(--foreground)_12%,transparent)] text-foreground hover-fine:bg-[color-mix(in_srgb,var(--foreground)_19%,transparent)]",
      /** The same pair, below the horizon. */
      groundPrimary:
        "bg-ground-foreground text-ground hover-fine:bg-[color-mix(in_srgb,var(--ground-foreground)_88%,var(--ground))]",
      groundSecondary:
        "bg-ground-raised text-ground-foreground hover-fine:bg-ground-border",
      danger:
        "bg-danger text-white hover-fine:bg-[color-mix(in_srgb,var(--danger)_88%,black)]",
    },
  },
  defaultVariants: { variant: "primary" },
});

export type ButtonVariant = NonNullable<
  VariantProps<typeof buttonVariants>["variant"]
>;

/** A styled kit button. Chain children onto it. */
export const Button = <M, R = never>(
  h: Html.H<M>,
  options: {
    readonly variant?: ButtonVariant;
    readonly element?: ButtonElement<M, R>;
    readonly props?: ButtonProps;
    readonly onPress?: M;
  } = {},
) =>
  KitButton(h, {
    element: options.element,
    props: options.props,
    onPress: options.onPress,
  }).class(buttonVariants({ variant: options.variant }));
