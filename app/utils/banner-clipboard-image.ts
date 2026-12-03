/** Prefer the bitmap flavour when an application supplies both bitmap and vector data. */
export function clipboardImage(data: DataTransfer): File | undefined {
  const files = Array.from(data.files)
  const bitmap = files.find(file => /^image\/(png|jpeg|gif|webp|avif)$/i.test(file.type))
  if (bitmap) return bitmap
  const vector = files.find(file => file.type === 'image/svg+xml')
  if (vector) return vector
  const svg = data.getData('image/svg+xml') || data.getData('text/plain')
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(svg))
    return new File([svg], 'Pasted artwork.svg', { type: 'image/svg+xml' })
}

/** Decode vector artwork as an isolated image and upload pixels through the normal media path. */
export async function preparePastedImage(file: File): Promise<File> {
  if (file.size > 20 * 1024 * 1024) throw new Error('Please paste an image smaller than 20 MiB.')
  if (file.type !== 'image/svg+xml') return file
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 32_000_000) throw new Error('Please resize this artwork and paste again.')
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not read this artwork.')
    context.drawImage(image, 0, 0)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('Could not prepare the pasted artwork.')
    return new File([png], file.name.replace(/\.svg$/i, '') + '.png', { type: 'image/png' })
  } finally {
    URL.revokeObjectURL(url)
  }
}
