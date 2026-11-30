import { useCallback, useRef, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

/** `ask(text, yesLabel)` resolves true on the confirm button, false on cancel or dismiss. Render `node` once. */
export function useConfirm(): [(text: string, yes?: string) => Promise<boolean>, React.ReactNode] {
  const [state, setState] = useState<{ text: string; yes: string } | null>(null)
  const resolver = useRef<((v: boolean) => void) | null>(null)

  const ask = useCallback(
    (text: string, yes = "Send") =>
      new Promise<boolean>((resolve) => {
        resolver.current = resolve
        setState({ text, yes })
      }),
    [],
  )

  const done = (v: boolean) => {
    resolver.current?.(v)
    resolver.current = null
    setState(null)
  }

  const node = (
    <AlertDialog open={state !== null} onOpenChange={(open) => !open && done(false)}>
      <AlertDialogContent id="confirmModal" className="rounded-3xl shadow-xl">
        <AlertDialogHeader>
          <AlertDialogTitle className="sr-only">Please confirm</AlertDialogTitle>
          <AlertDialogDescription id="confirmText" className="text-lg leading-snug font-semibold text-foreground">
            {state?.text}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel id="confirmNo" onClick={() => done(false)}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction id="confirmYes" onClick={() => done(true)}>
            {state?.yes}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return [ask, node]
}
