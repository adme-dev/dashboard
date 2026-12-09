import { bannerFontTargets, matchingBannerFontWeight, SYSTEM_FONT_WEB_FALLBACKS, type BannerFontLayer } from './fonts'

export interface GoogleFont {
  family: string
  category: 'sans-serif' | 'serif' | 'display' | 'handwriting' | 'monospace' | 'custom'
  weights: number[]
}

// Curated font picker catalogue. Renderers use the same supported weights.
export const GOOGLE_FONTS: GoogleFont[] = [
  // Sans-Serif
  { family: 'Inter', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Roboto', category: 'sans-serif', weights: [300, 400, 500, 700, 900] },
  { family: 'Open Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Montserrat', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Lato', category: 'sans-serif', weights: [300, 400, 700, 900] },
  { family: 'Poppins', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Nunito', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Nunito Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Raleway', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Ubuntu', category: 'sans-serif', weights: [300, 400, 500, 700] },
  { family: 'Rubik', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Work Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Manrope', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'DM Sans', category: 'sans-serif', weights: [400, 500, 700] },
  { family: 'Barlow', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Barlow Condensed', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Barlow Semi Condensed', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Source Sans 3', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'PT Sans', category: 'sans-serif', weights: [400, 700] },
  { family: 'Karla', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Cabin', category: 'sans-serif', weights: [400, 500, 600, 700] },
  { family: 'Outfit', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Figtree', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Plus Jakarta Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Space Grotesk', category: 'sans-serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Archivo', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Archivo Black', category: 'sans-serif', weights: [400] },
  { family: 'Oswald', category: 'sans-serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Titillium Web', category: 'sans-serif', weights: [300, 400, 600, 700, 900] },
  { family: 'Mukta', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Quicksand', category: 'sans-serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Mulish', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Noto Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Fira Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Fira Sans Condensed', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Lexend', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Overpass', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Exo 2', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'IBM Plex Sans', category: 'sans-serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Roboto Condensed', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Bebas Neue', category: 'sans-serif', weights: [400] },
  { family: 'Anton', category: 'sans-serif', weights: [400] },
  { family: 'Kanit', category: 'sans-serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  // Serif
  { family: 'Playfair Display', category: 'serif', weights: [400, 500, 600, 700, 800, 900] },
  { family: 'Merriweather', category: 'serif', weights: [300, 400, 700, 900] },
  { family: 'Lora', category: 'serif', weights: [400, 500, 600, 700] },
  { family: 'PT Serif', category: 'serif', weights: [400, 700] },
  { family: 'Noto Serif', category: 'serif', weights: [400, 700] },
  { family: 'Libre Baskerville', category: 'serif', weights: [400, 700] },
  { family: 'Cormorant Garamond', category: 'serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Crimson Text', category: 'serif', weights: [400, 600, 700] },
  { family: 'EB Garamond', category: 'serif', weights: [400, 500, 600, 700, 800] },
  { family: 'Bitter', category: 'serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'DM Serif Display', category: 'serif', weights: [400] },
  { family: 'Josefin Slab', category: 'serif', weights: [300, 400, 500, 600, 700] },
  { family: 'Spectral', category: 'serif', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Fraunces', category: 'serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Bodoni Moda', category: 'serif', weights: [400, 500, 600, 700, 800, 900] },
  { family: 'Source Serif 4', category: 'serif', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'IBM Plex Serif', category: 'serif', weights: [300, 400, 500, 600, 700] },
  // Display
  { family: 'Abril Fatface', category: 'display', weights: [400] },
  { family: 'Righteous', category: 'display', weights: [400] },
  { family: 'Bungee', category: 'display', weights: [400] },
  { family: 'Alfa Slab One', category: 'display', weights: [400] },
  { family: 'Passion One', category: 'display', weights: [400, 700, 900] },
  { family: 'Black Ops One', category: 'display', weights: [400] },
  { family: 'Teko', category: 'display', weights: [300, 400, 500, 600, 700] },
  { family: 'Fredoka', category: 'display', weights: [300, 400, 500, 600, 700] },
  { family: 'Comfortaa', category: 'display', weights: [300, 400, 500, 600, 700] },
  { family: 'Staatliches', category: 'display', weights: [400] },
  { family: 'Russo One', category: 'display', weights: [400] },
  { family: 'Permanent Marker', category: 'display', weights: [400] },
  { family: 'Lilita One', category: 'display', weights: [400] },
  { family: 'Lobster', category: 'display', weights: [400] },
  { family: 'Pacifico', category: 'display', weights: [400] },
  { family: 'Monoton', category: 'display', weights: [400] },
  { family: 'Ultra', category: 'display', weights: [400] },
  { family: 'Bowlby One SC', category: 'display', weights: [400] },
  { family: 'Bungee Shade', category: 'display', weights: [400] },
  { family: 'Audiowide', category: 'display', weights: [400] },
  // Handwriting
  { family: 'Dancing Script', category: 'handwriting', weights: [400, 500, 600, 700] },
  { family: 'Caveat', category: 'handwriting', weights: [400, 500, 600, 700] },
  { family: 'Great Vibes', category: 'handwriting', weights: [400] },
  { family: 'Sacramento', category: 'handwriting', weights: [400] },
  { family: 'Kalam', category: 'handwriting', weights: [300, 400, 700] },
  { family: 'Indie Flower', category: 'handwriting', weights: [400] },
  { family: 'Satisfy', category: 'handwriting', weights: [400] },
  { family: 'Covered By Your Grace', category: 'handwriting', weights: [400] },
  { family: 'Shadows Into Light', category: 'handwriting', weights: [400] },
  { family: 'Alex Brush', category: 'handwriting', weights: [400] },
  // Monospace
  { family: 'Fira Code', category: 'monospace', weights: [300, 400, 500, 600, 700] },
  { family: 'JetBrains Mono', category: 'monospace', weights: [300, 400, 500, 600, 700, 800] },
  { family: 'Source Code Pro', category: 'monospace', weights: [300, 400, 500, 600, 700, 800, 900] },
  { family: 'Roboto Mono', category: 'monospace', weights: [300, 400, 500, 600, 700] },
  { family: 'Space Mono', category: 'monospace', weights: [400, 700] },
  { family: 'IBM Plex Mono', category: 'monospace', weights: [300, 400, 500, 600, 700] },
  { family: 'Inconsolata', category: 'monospace', weights: [300, 400, 500, 600, 700, 800, 900] }
]

// These families are supplied by the browser host.
export const SYSTEM_FONTS: GoogleFont[] = [
  { family: 'Arial', category: 'sans-serif', weights: [400, 700] },
  { family: 'Helvetica', category: 'sans-serif', weights: [400, 700] },
  { family: 'Georgia', category: 'serif', weights: [400, 700] },
  { family: 'Times New Roman', category: 'serif', weights: [400, 700] },
  { family: 'Courier New', category: 'monospace', weights: [400, 700] },
  { family: 'Verdana', category: 'sans-serif', weights: [400, 700] },
  { family: 'Trebuchet MS', category: 'sans-serif', weights: [400, 700] },
  { family: 'Impact', category: 'sans-serif', weights: [400] }
]

export const SYSTEM_FONT_FAMILIES = new Set(SYSTEM_FONTS.map(font => font.family))

const GOOGLE_FONTS_BY_NAME = new Map(GOOGLE_FONTS.map(font => [font.family.toLowerCase(), font]))
const GOOGLE_FONT_CSS = 'https://fonts.googleapis.com/css2?family='

export function collectBannerGoogleFonts(layers: readonly BannerFontLayer[], customFamilies: ReadonlySet<string>) {
  const fonts = new Map<string, Set<number>>()
  for (const { fontFamily, fontAssetId, fontWeight } of bannerFontTargets(layers)) {
    const webFallback = !fontAssetId && fontFamily ? SYSTEM_FONT_WEB_FALLBACKS[fontFamily] : undefined
    if (webFallback) {
      const weights = fonts.get(webFallback) ?? new Set<number>()
      weights.add(400)
      fonts.set(webFallback, weights)
    }
    if (!fontFamily || fontAssetId || SYSTEM_FONT_FAMILIES.has(fontFamily) || customFamilies.has(fontFamily)) continue
    const family = GOOGLE_FONTS_BY_NAME.get(fontFamily.toLowerCase())?.family ?? fontFamily
    const weights = fonts.get(family) ?? new Set<number>()
    weights.add(fontWeight || 400)
    fonts.set(family, weights)
  }
  return fonts
}

export function bannerGoogleFontUrls(family: string, requested: Iterable<number>): string[] {
  const catalogFont = GOOGLE_FONTS_BY_NAME.get(family.toLowerCase())
  const familyParam = encodeURIComponent(catalogFont?.family ?? family).replace(/%20/g, '+')
  const weights = Array.from(requested).filter(weight => Number.isInteger(weight) && weight >= 1 && weight <= 1000)
  if (!weights.length) weights.push(400)
  const matched = catalogFont
    ? weights.map(weight => matchingBannerFontWeight(catalogFont.weights, weight) ?? 400)
    : weights
  const axis = [...new Set(matched)].sort((a, b) => a - b).join(';')
  const weightedUrl = `${GOOGLE_FONT_CSS}${familyParam}:wght@${axis}&display=swap`
  if (catalogFont || axis === '400') return [weightedUrl]

  // Saved designs can contain families outside the picker catalogue. Load the
  // default face too in case Google rejects their requested weight combination.
  return [`${GOOGLE_FONT_CSS}${familyParam}&display=swap`, weightedUrl]
}

export function buildBannerGoogleFontLinks(layers: readonly BannerFontLayer[], customFamilies: ReadonlySet<string>): string {
  // The API can reject an entire stylesheet if any family's weights are invalid.
  return Array.from(collectBannerGoogleFonts(layers, customFamilies), ([family, weights]) => bannerGoogleFontUrls(family, weights))
    .flat()
    .map(url => `<link href="${url}" rel="stylesheet">`)
    .join('\n')
}

/** Invalidate previously rendered artwork only when it uses Google Fonts. */
export function bannerGoogleFontRevision(layers: readonly BannerFontLayer[], customFamilies: ReadonlySet<string>): number | undefined {
  return collectBannerGoogleFonts(layers, customFamilies).size ? 1 : undefined
}
