import { Toaster } from "@/components/ui/sonner"
import { usePath } from "@/lib/router"
import Kiosk from "@/screens/Kiosk"
import Barista from "@/screens/Barista"
import Owner from "@/screens/Owner"
import Phone from "@/screens/Phone"

// One bundle serves four roles; the path picks the screen. The server returns this same page for
// /, /barista, /owner and /m/{pairId}, so a reload or a scanned QR lands on the right one.
export default function App() {
  const path = usePath()
  let screen
  if (path === "/barista") screen = <Barista />
  else if (path === "/owner") screen = <Owner />
  else if (path.startsWith("/m/")) screen = <Phone pairId={decodeURIComponent(path.slice(3))} />
  else screen = <Kiosk />
  return (
    <>
      {screen}
      <Toaster position="bottom-center" richColors />
    </>
  )
}
