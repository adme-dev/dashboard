<script setup lang="ts">
import { shapeClip } from '~~/shared/bannerShapes'
import { bannerCornerRadii } from '~~/shared/bannerCornerRadii'
import { bannerDropShadowFilter, effectStyleFromLayer } from '~~/shared/bannerEffects'
import type { Layer } from '~/types/banner-studio'

const props = defineProps<{
  layer: Layer
  isActive: boolean
}>()

const { getFeedOverride } = useBannerFeeds()
const displayFillColor = computed(() => getFeedOverride(props.layer.id, 'fillColor') ?? props.layer.fillColor ?? 'rgba(255,255,255,0.1)')
const effects = computed(() => effectStyleFromLayer(props.layer as unknown as Record<string, unknown>))
const shadow = computed(() => bannerDropShadowFilter(props.layer.shapeDropShadow))
const shapeStyle = computed(() => ({
  background: displayFillColor.value,
  clipPath: shapeClip(props.layer.rectShape),
  borderRadius: props.layer.rectShape === 'ellipse' ? '50%' : bannerCornerRadii(props.layer.cornerRadii) ?? `${props.layer.borderRadius ?? 0}px`,
  filter: effects.value.visualFilter
}))
</script>

<template>
  <div v-if="shadow" class="w-full h-full pointer-events-none" :style="{ filter: shadow }">
    <div class="w-full h-full" :style="shapeStyle" />
  </div>
  <div v-else class="w-full h-full pointer-events-none" :style="shapeStyle" />
</template>
