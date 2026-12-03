<script setup lang="ts">
import { shapeClip } from '~~/shared/bannerShapes'
import { bannerCornerRadii } from '~~/shared/bannerCornerRadii'
import { effectStyleFromLayer } from '~~/shared/bannerEffects'
import type { Layer } from '~/types/banner-studio'

const props = defineProps<{
  layer: Layer
  isActive: boolean
}>()

const { getFeedOverride } = useBannerFeeds()
const displayFillColor = computed(() => getFeedOverride(props.layer.id, 'fillColor') ?? props.layer.fillColor ?? 'rgba(255,255,255,0.1)')
const effects = computed(() => effectStyleFromLayer(props.layer as unknown as Record<string, unknown>))
</script>

<template>
  <div
    class="w-full h-full pointer-events-none"
    :style="{
      background: displayFillColor,
      clipPath: shapeClip(layer.rectShape),
      borderRadius: layer.rectShape === 'ellipse' ? '50%' : bannerCornerRadii(layer.cornerRadii) ?? `${layer.borderRadius ?? 0}px`,
      filter: effects.visualFilter
    }"
  />
</template>
