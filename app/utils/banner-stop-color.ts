import { ColorTranslator } from 'colortranslator'

function parse(color: string) {
  return new ColorTranslator(color.toLowerCase() === 'transparent' ? '#00000000' : color)
}

export function stopOpacity(color: string) {
  try { return Math.round(parse(color).A * 100) } catch { return 100 }
}

export function withStopOpacity(color: string, percent: number) {
  if (!Number.isFinite(percent)) return color
  try { return parse(color).setA(Math.max(0, Math.min(100, percent)) / 100).HEXA } catch { return color }
}
