import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"

import * as React from "react"

import { cn } from "@/lib/utils"

// Material 3 buttons. Always a pill: the radius is important so a screen's own rounded-xl cannot square one off.
const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-full! text-sm font-medium gap-2 transition-[background-color,box-shadow,transform] duration-200 outline-none [&_svg]:pointer-events-none [&_svg]:size-[1.125rem] [&_svg]:shrink-0 focus-visible:ring-4 focus-visible:ring-primary/30 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 data-disabled:pointer-events-none data-disabled:opacity-40",
  {
    variants: {
      variant: {
        // filled
        default: "bg-primary text-primary-foreground shadow-sm hover:bg-primary/92 hover:shadow-md",
        noShadow: "bg-primary text-primary-foreground hover:bg-primary/92",
        // tonal
        neutral: "bg-secondary-container text-on-secondary-container hover:shadow-sm hover:brightness-[0.97]",
        // outlined
        reverse: "border border-outline bg-transparent text-primary hover:bg-primary/8",
        // text
        ghost: "bg-transparent text-primary hover:bg-primary/8",
      },
      size: {
        default: "h-10 px-6",
        xs: "h-8 gap-1.5 px-3 text-xs [&_svg]:size-3.5",
        sm: "h-9 px-4",
        lg: "h-14 px-8 text-base",
        icon: "size-10 px-0",
        "icon-xs": "size-8 px-0 [&_svg]:size-3.5",
        "icon-sm": "size-9 px-0",
        "icon-lg": "size-14 px-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

function Button({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof ButtonPrimitive> &
  VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
