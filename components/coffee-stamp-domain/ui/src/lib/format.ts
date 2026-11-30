export const eur = (cents: number) => "€" + (Math.max(0, cents) / 100).toFixed(2)
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
