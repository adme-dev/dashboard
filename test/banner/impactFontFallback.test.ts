import { describe, expect, it } from 'vitest'
import { buildBannerHTML } from '../../app/utils/banner-html-builder'
import { buildBannerHTML as buildServerBannerHTML } from '../../server/utils/banner/htmlBuilder'
import { collectBannerGoogleFonts } from '../../shared/banner/googleFonts'
import { bannerFontFamily } from '../../app/utils/banner-font-family'
import type { Layer } from '../../app/types/banner-studio'

const impact = { id: 1, type: 'text', text: 'CANNON ALPHA', fontFamily: 'Impact', fontWeight: 700, fontSize: 96, x: 0, y: 0, w: 1000, h: 120 } as Layer
const arial = { ...impact, id: 2, fontFamily: 'Arial' } as Layer

// The Linux share/export renderer has no Impact, so headlines fell back to a wide sans and collided (Brighton GWM carousel, 9 Dec 2026).
describe('Impact web fallback', () => {
  it('loads Anton whenever Impact is used and only then', () => {
    expect([...collectBannerGoogleFonts([impact], new Set()).keys()]).toEqual(['Anton'])
    expect(collectBannerGoogleFonts([arial], new Set()).size).toBe(0)
  })

  it('stacks Anton after Impact in client and server builds', () => {
    for (const build of [buildBannerHTML, buildServerBannerHTML]) {
      const html = build('custom_1200x1200', [impact, arial], { includeAnimations: false })
      expect(html).toContain("font-family:'Impact','Anton',sans-serif;")
      expect(html).toContain("font-family:'Arial',sans-serif;")
      expect(html).toContain('family=Anton')
    }
  })

  it('keeps the editor stack in step', () => {
    expect(bannerFontFamily('Impact')).toBe("'Impact','Anton',sans-serif")
    expect(bannerFontFamily('Arial')).toBe("'Arial',sans-serif")
  })
})
