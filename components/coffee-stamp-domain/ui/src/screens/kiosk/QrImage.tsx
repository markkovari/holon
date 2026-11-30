// The server sends the QR as SVG markup. Shown through <img>, the browser renders it as an image and never
// runs anything in it, so there is no need to put the markup into the page.
export function QrImage({ svg, alt, className }: { svg: string; alt: string; className?: string }) {
  if (!svg) return null
  return <img alt={alt} className={className} src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)} />
}
