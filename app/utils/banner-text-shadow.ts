import { ColorTranslator } from 'colortranslator'

/** Return editable components only for simple shadows. Compound effects retain their CSS editor. */
export function readTextShadow(value: string) {
  const match = /^(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+([\d.]+)(?:px)?\s+(#[\da-f]{3,8}|rgba?\([^()]+\))$/i.exec(value.trim())
  if (!match) return null
  const [x, y, blur] = match.slice(1, 4).map(Number)
  if (![x, y, blur].every(Number.isFinite)) return null
  try {
    const color = new ColorTranslator(match[4]!)
    return { x: x!, y: y!, blur: blur!, color: color.HEX, opacity: Math.round(color.A * 100) }
  } catch { return null }
}

export function writeTextShadow(shadow: NonNullable<ReturnType<typeof readTextShadow>>) {
  const color = new ColorTranslator(shadow.color).setA(shadow.opacity / 100)
  return `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${color.HEXA}`
}
