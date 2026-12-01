import { Toaster } from "@/components/ui/sonner"
import { usePath } from "@/lib/router"
import { useTheme } from "@/lib/theme"
import Kiosk from "@/screens/Kiosk"
import Barista from "@/screens/Barista"
import Customer from "@/screens/Customer"
import Owner from "@/screens/Owner"
import Phone from "@/screens/Phone"
import Shops from "@/screens/Shops"

// One bundle serves every role; the path picks the screen. The server returns this same page for
// /, /shops, /kiosk, /me, /barista, /owner and /m/{pairId}, so a reload or a scanned QR lands on the right one.
export default function App() {
  const path = usePath()
  const { resolved } = useTheme()
  let screen
  if (path === "/barista") screen = <Barista />
  else if (path === "/owner") screen = <Owner />
  else if (path === "/me") screen = <Customer />
  else if (path === "/kiosk") screen = <Kiosk />
  else if (path.startsWith("/m/")) screen = <Phone pairId={decodeURIComponent(path.slice(3))} />
  else screen = <Shops />
  return (
    <>
      {screen}
      <Toaster position="bottom-center" richColors theme={resolved} />
    </>
  )
}
