export const shapeOptions = [
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'sunburst', label: 'Sunburst' },
  { value: 'speech-bubble', label: 'Speech bubble' }
] as const

export type BannerShape = typeof shapeOptions[number]['value']

const rays = Array.from({ length: 32 }, (_, index) => {
  const angle = index * Math.PI / 16 - Math.PI / 2
  const radius = index % 2 ? 36 : 50
  return [(50 + radius * Math.cos(angle)).toFixed(2) + '%', (50 + radius * Math.sin(angle)).toFixed(2) + '%'].join(' ')
})

export function shapeClip(shape?: BannerShape) {
  switch (shape) {
    case 'triangle': return 'polygon(50% 0%,100% 100%,0% 100%)'
    case 'sunburst': return 'polygon(' + rays.join(',') + ')'
    case 'speech-bubble': return 'polygon(0% 0%,100% 0%,100% 78%,40% 78%,18% 100%,18% 78%,0% 78%)'
    default: return undefined
  }
}
