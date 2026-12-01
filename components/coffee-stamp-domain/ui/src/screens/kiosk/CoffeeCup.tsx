import { cn } from "@/lib/utils"

export function CoffeeCup({ drink, className }: { drink: string; className?: string }) {
  const n = drink.toLowerCase()
  const isIced = /iced|cold|tonic|frappe/.test(n)
  const isMatcha = /matcha|tea|chai/.test(n)
  const isEspresso = /espresso|cortado|macchiato|ristretto/.test(n)
  const isFilter = /pour|filter|drip|americano/.test(n)

  if (isIced) {
    return (
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
        <path d="M38 6l4-2-4 18" stroke="#92400e" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M18 22h28l-4 34a4 4 0 0 1-4 3H26a4 4 0 0 1-4-3l-4-34Z" fill="#fde68a" stroke="#78350f" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M20 34h24l-2.5 22a3 3 0 0 1-3 2.5h-13a3 3 0 0 1-3-2.5L20 34Z" fill="#b45309" opacity="0.88" />
        <rect x="24" y="26" width="7" height="7" rx="1.5" fill="#fff" opacity="0.85" transform="rotate(-8 24 26)" />
        <rect x="34" y="28" width="7" height="7" rx="1.5" fill="#fff" opacity="0.85" transform="rotate(10 34 28)" />
        <path d="M15 22h34a2 2 0 0 0 0-4H15a2 2 0 0 0 0 4Z" fill="#fff" stroke="#78350f" strokeWidth="2.4" />
      </svg>
    )
  }

  if (isMatcha) {
    return (
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
        <path d="M24 14c0-3 2-5 2-7M34 13c0-3 2-5 2-7" stroke="#65a30d" strokeWidth="2.4" strokeLinecap="round" opacity="0.7" />
        <path d="M14 22h30v20a14 14 0 0 1-14 14h-2a14 14 0 0 1-14-14V22Z" fill="#ecfccb" stroke="#3f6212" strokeWidth="2.5" />
        <path d="M16 25h26v16a12 12 0 0 1-12 12h-2a12 12 0 0 1-12-12V25Z" fill="#65a30d" />
        <ellipse cx="29" cy="25" rx="13" ry="3.5" fill="#bef264" />
        <path d="M44 26h4a6 6 0 0 1 0 12h-4" stroke="#3f6212" strokeWidth="2.8" strokeLinecap="round" />
        <ellipse cx="29" cy="57" rx="18" ry="3" fill="#d9f99d" stroke="#3f6212" strokeWidth="2" />
      </svg>
    )
  }

  if (isEspresso) {
    return (
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
        <path d="M25 18c0-3 2-5 2-7M35 17c0-3 2-5 2-7" stroke="#92400e" strokeWidth="2.4" strokeLinecap="round" opacity="0.65" />
        <path d="M16 26h28v15a13 13 0 0 1-13 13h-2a13 13 0 0 1-13-13V26Z" fill="#fffbeb" stroke="#451a03" strokeWidth="2.5" />
        <path d="M18 30h24v11a11 11 0 0 1-11 11h-2a11 11 0 0 1-11-11V30Z" fill="#451a03" />
        <ellipse cx="30" cy="30" rx="12" ry="3.2" fill="#d97706" />
        <path d="M44 30h4a5.5 5.5 0 0 1 0 11h-4" stroke="#451a03" strokeWidth="2.8" strokeLinecap="round" />
        <ellipse cx="30" cy="56" rx="19" ry="3" fill="#fef3c7" stroke="#451a03" strokeWidth="2" />
      </svg>
    )
  }

  if (isFilter) {
    return (
      <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
        <path d="M26 12c0-3 2-5 2-7M36 12c0-3 2-5 2-7" stroke="#b45309" strokeWidth="2.4" strokeLinecap="round" opacity="0.65" />
        <path d="M20 20h24l4 31a5 5 0 0 1-5 5H21a5 5 0 0 1-5-5l4-31Z" fill="#fef3c7" stroke="#78350f" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M18 35h28l2 16a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4l2-16Z" fill="#92400e" />
        <ellipse cx="32" cy="35" rx="14" ry="3" fill="#d97706" />
        <path d="M44 25h5a6 6 0 0 1 0 12h-3" stroke="#78350f" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    )
  }

  // Default: Flat White / Latte specialty cup with velvety microfoam
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
      <path d="M25 13c0-3 2-5 2-7M35 12c0-3 2-5 2-7" stroke="#92400e" strokeWidth="2.4" strokeLinecap="round" opacity="0.65" />
      <path d="M14 21h30v21a14 14 0 0 1-14 14h-2a14 14 0 0 1-14-14V21Z" fill="#fff7ed" stroke="#78350f" strokeWidth="2.5" />
      <path d="M16 26h26v16a12 12 0 0 1-12 12h-2a12 12 0 0 1-12-12V26Z" fill="#b45309" />
      <ellipse cx="29" cy="25" rx="13" ry="4" fill="#fde68a" />
      <path d="M29 27c-2.5-1.6-4-3.2-2.2-4.3 1.1-.7 2.2.3 2.2 1.1 0-.8 1.1-1.8 2.2-1.1 1.8 1.1.3 2.7-2.2 4.3Z" fill="#fff" />
      <path d="M44 25h4.5a6.5 6.5 0 0 1 0 13H44" stroke="#78350f" strokeWidth="2.8" strokeLinecap="round" />
      <ellipse cx="29" cy="57" rx="19" ry="3" fill="#fed7aa" stroke="#78350f" strokeWidth="2" />
    </svg>
  )
}
