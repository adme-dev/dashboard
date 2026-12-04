<script setup lang="ts">
import type { FirstPageModel } from '~/utils/clientReportFirstPage'

const props = withDefaults(defineProps<{
  model: FirstPageModel
  logo?: string | null
  websites?: string[]
  variant?: 'portal' | 'print'
  insightPending?: boolean
}>(), {
  logo: null,
  websites: () => [],
  variant: 'portal',
  insightPending: false
})

// The client PDF shows only what resolved: figures with no value and charts
// with nothing to chart are left out rather than printed as "—" or an empty box.
const isPrint = computed(() => props.variant === 'print')
const visibleKpis = computed(() => isPrint.value ? props.model.kpis.filter(kpi => kpi.value !== '—') : props.model.kpis)
const showSpendCard = computed(() => !isPrint.value || !props.model.spend.withheldNote)
const showConversionsCard = computed(() => !isPrint.value || !props.model.conversions.emptyNote)

const definitions = {
  spend: 'Sum of stored daily media costs in the verified account currency. Daily rounding can differ from the provider’s period total.',
  clicks: 'The platform counts ad clicks. A website visit requires the tag to load and can include multiple clicks.',
  google_conversions: 'Google counts primary actions and can split credit across ad interactions, producing fractional conversions.',
  meta_conversions: 'Meta attributes actions under its own reporting window. A customer may also receive Google credit.'
}

// Bars scale to the largest value so the label always fits beside the longest bar.
function width(value: number, max: number): string {
  return max > 0 ? `${Math.max((value / max) * 80, 1).toFixed(2)}%` : '1%'
}
</script>

<template>
  <section
    id="first-page"
    class="first-page"
    :class="variant === 'print' ? 'first-page--print' : 'first-page--portal'"
    aria-label="Report summary"
  >
    <header class="fp-header">
      <div class="fp-identity">
        <img
          v-if="logo"
          :src="logo"
          :alt="model.title"
          class="fp-logo"
        >
        <div class="min-w-0">
          <p class="fp-eyebrow">
            Monthly digital marketing summary
          </p>
          <h1 class="fp-title">
            {{ model.title }}
          </h1>
          <p v-if="websites.length" class="fp-website">
            {{ websites.join(' · ') }}
          </p>
        </div>
      </div>
      <div class="fp-period">
        <b>{{ model.monthLabel }}</b>
        <span>{{ model.rangeLabel }}<template v-if="model.currency"> · {{ model.currency }}</template></span>
      </div>
    </header>

    <aside class="fp-takeaway">
      <b class="fp-takeaway-head">Executive summary</b>{{ model.summary }}
      <strong v-if="model.paidFreshnessNote">{{ model.paidFreshnessNote }}</strong>
    </aside>
    <dl v-if="visibleKpis.length" class="fp-kpis">
      <div
        v-for="kpi in visibleKpis"
        :key="kpi.key"
        class="fp-kpi"
        :class="`fp-kpi--${kpi.accent}`"
      >
        <dt>
          <UTooltip v-if="variant === 'portal'" :text="definitions[kpi.key]">
            <span tabindex="0">{{ kpi.label }} ⓘ</span>
          </UTooltip><template v-else>
            {{ kpi.label }}
          </template>
        </dt>
        <dd class="fp-kpi-value">
          {{ kpi.value }}
        </dd>
        <dd v-if="variant === 'print'" class="fp-kpi-note">
          {{ definitions[kpi.key] }}
        </dd>
        <dd v-for="note in kpi.notes" :key="note" class="fp-kpi-note">
          {{ note }}
        </dd>
      </div>
    </dl>

    <div v-if="showSpendCard || showConversionsCard" class="fp-charts">
      <div v-if="showSpendCard" class="fp-card">
        <h2>Where the budget went</h2>
        <p class="fp-note">
          Spend by channel, {{ model.shortRangeLabel }}<template v-if="model.spend.totalLabel">
            ({{ model.currency }}, share of {{ model.spend.totalLabel }})
          </template>
        </p>
        <p v-if="model.spend.withheldNote" class="fp-empty">
          {{ model.spend.withheldNote }}
        </p>
        <ul v-else class="fp-bars" role="list">
          <li v-for="bar in model.spend.bars" :key="bar.key" class="fp-bar-row">
            <span class="fp-bar-label">{{ bar.label }}</span>
            <div class="fp-bar-cell">
              <div class="fp-bar-track">
                <div
                  class="fp-bar"
                  :style="{ width: width(bar.spend, model.spend.bars[0]?.spend ?? 0), background: bar.tone }"
                  role="img"
                  :aria-label="`${bar.label}: ${bar.spendLabel}, ${bar.shareLabel} of spend`"
                />
                <span class="fp-bar-value">{{ bar.spendLabel }}</span>
              </div>
              <span class="fp-bar-sub"><template v-if="bar.shareLabel.endsWith('%')">{{ bar.shareLabel }} of spend</template><template v-else>{{ bar.shareLabel }}</template><template v-if="bar.deliveryNote"> · {{ bar.deliveryNote }}</template></span>
            </div>
          </li>
        </ul>
      </div>

      <div v-if="showConversionsCard" class="fp-card">
        <h2>What Google Ads counted as conversions</h2>
        <p class="fp-note">
          Google Ads primary conversions, {{ model.shortRangeLabel }}.<template v-if="model.conversions.metaTotalLabel">
            Meta’s {{ model.conversions.metaTotalLabel }} are counted separately.
          </template>
        </p>
        <p v-if="model.conversions.emptyNote" class="fp-empty">
          {{ model.conversions.emptyNote }}
        </p>
        <template v-else>
          <p class="fp-subhead">
            By campaign type
          </p>
          <ul class="fp-bars" role="list">
            <li v-for="bar in model.conversions.byCampaignType" :key="bar.key" class="fp-bar-row">
              <span class="fp-bar-label">{{ bar.label }}</span>
              <div class="fp-bar-cell">
                <div class="fp-bar-track">
                  <div
                    class="fp-bar"
                    :style="{ width: width(bar.conversions, model.conversions.byCampaignType[0]?.conversions ?? 0), background: bar.tone }"
                    role="img"
                    :aria-label="`${bar.label}: ${bar.conversionsLabel} conversions`"
                  />
                  <span class="fp-bar-value">{{ bar.conversionsLabel }}</span>
                </div>
                <span v-if="bar.costPerConversionLabel" class="fp-bar-sub">{{ bar.costPerConversionLabel }}</span>
              </div>
            </li>
          </ul>
          <template v-if="model.conversions.byAction.length">
            <p class="fp-subhead">
              By primary action ({{ model.conversions.byActionTotalLabel }})
            </p>
            <div class="fp-stack" role="img" :aria-label="model.conversions.byAction.map(a => `${a.label} ${a.conversionsLabel}`).join(', ')">
              <span
                v-for="seg in model.conversions.byAction"
                :key="seg.label"
                class="fp-stack-seg"
                :style="{ flexGrow: seg.conversions, background: seg.tone }"
              >{{ seg.share >= 0.04 ? seg.conversionsLabel : '' }}</span>
            </div>
            <ul class="fp-legend" role="list">
              <li v-for="seg in model.conversions.byAction" :key="seg.label">
                <i :style="{ background: seg.tone }" />{{ seg.label }} <span class="tabular-nums">{{ seg.conversionsLabel }}</span>
              </li>
            </ul>
          </template>
          <p v-if="model.conversions.byActionNote" class="fp-note fp-note--after">
            {{ model.conversions.byActionNote }}
          </p>
        </template>
      </div>
    </div>

    <aside v-if="model.insight" class="fp-takeaway">
      <b class="fp-takeaway-head">{{ model.insight.headline }}</b>
      {{ model.insight.body }}
    </aside>
    <p v-else-if="insightPending" class="fp-takeaway fp-takeaway--pending">
      Reading Search keywords for this period…
    </p>

    <footer class="fp-footer">
      {{ model.sources.join(' ') }}
    </footer>
  </section>
</template>

<style scoped>
.first-page {
  --fp-ink: var(--ui-text-highlighted);
  --fp-muted: var(--ui-text-muted);
  --fp-line: var(--ui-border);
  --fp-soft: var(--ui-bg-elevated);
  --fp-track: var(--ui-bg-accented);
  color: var(--fp-ink);
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.first-page--print {
  --fp-ink: #1b2430;
  --fp-muted: #5b6676;
  --fp-line: #d6dce4;
  --fp-soft: #f3f6fa;
  --fp-track: transparent;
  font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  background: #fff;
}
.first-page--portal {
  border: 1px solid var(--fp-line);
  border-radius: 0.5rem;
  padding: 1rem;
}
@media (min-width: 640px) { .first-page--portal { padding: 1.5rem; } }

.fp-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 0.75rem 1.5rem; border-bottom: 2px solid var(--fp-ink); padding-bottom: 0.75rem; }
.fp-identity { display: flex; align-items: flex-end; gap: 0.75rem; min-width: 0; }
.fp-logo { width: 44px; height: 44px; object-fit: contain; border-radius: 6px; }
.fp-eyebrow { font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--fp-muted); margin: 0; }
.fp-title { margin: 0.15rem 0 0; font-size: 1.6rem; line-height: 1.15; font-weight: 700; overflow-wrap: anywhere; }
.fp-website { margin: 0.15rem 0 0; font-size: 0.75rem; color: var(--fp-muted); overflow-wrap: anywhere; }
.fp-period { text-align: left; }
@media (min-width: 640px) { .fp-period { text-align: right; } }
.fp-period b { display: block; font-size: 1.1rem; }
.fp-period span { font-size: 0.75rem; color: var(--fp-muted); }

.fp-kpis { display: grid; grid-template-columns: 1fr; gap: 0.75rem; margin: 1.1rem 0 0; align-items: start; }
@media (min-width: 640px) { .fp-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (min-width: 1024px) { .fp-kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.fp-kpi { border: 1px solid var(--fp-line); border-top-width: 4px; border-radius: 0.5rem; padding: 0.7rem 0.85rem; min-width: 0; }
.fp-kpi--total { border-top-color: var(--fp-ink); }
.fp-kpi--google { border-top-color: #2f6fdf; }
.fp-kpi--meta { border-top-color: #e07b24; }
.fp-kpi dt { font-size: 0.8rem; font-weight: 600; color: var(--fp-muted); }
.fp-kpi-value { margin: 0.2rem 0 0.15rem; font-size: 1.75rem; line-height: 1.1; font-weight: 700; font-variant-numeric: tabular-nums; }
.fp-kpi-note { margin: 0; font-size: 0.72rem; line-height: 1.35; color: var(--fp-muted); }

.fp-charts { display: grid; grid-template-columns: 1fr; gap: 1.5rem; margin-top: 1.5rem; align-items: start; }
@media (min-width: 1024px) { .fp-charts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2rem; } }
.fp-card { min-width: 0; }
.fp-card h2 { font-size: 1rem; font-weight: 700; margin: 0 0 0.1rem; break-after: avoid; }
.fp-note { font-size: 0.72rem; color: var(--fp-muted); margin: 0 0 0.6rem; }
.fp-note--after { margin: 0.5rem 0 0; }
.fp-empty { font-size: 0.8rem; color: var(--fp-muted); border: 1px dashed var(--fp-line); border-radius: 0.4rem; padding: 0.75rem; margin: 0.25rem 0 0; }
.fp-subhead { font-size: 0.66rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--fp-muted); margin: 0.6rem 0 0.35rem; }

.fp-bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.65rem; }
.fp-bar-row { display: grid; grid-template-columns: 1fr; gap: 0.2rem; }
@media (min-width: 640px) { .fp-bar-row { grid-template-columns: 9.5rem minmax(0, 1fr); gap: 0.75rem; align-items: start; } }
.fp-bar-label { font-size: 0.82rem; font-weight: 700; line-height: 1.25; }
.fp-bar-cell { min-width: 0; }
.fp-bar-track { display: flex; align-items: center; gap: 0.5rem; }
.fp-bar { height: 1.15rem; border-radius: 0.2rem; flex: none; }
.fp-bar-value { font-size: 0.8rem; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.fp-bar-sub { display: block; font-size: 0.7rem; color: var(--fp-muted); margin-top: 0.15rem; }

.fp-stack { display: flex; height: 1.3rem; border-radius: 0.2rem; overflow: hidden; }
.fp-stack-seg { flex-basis: 0; min-width: 4px; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 0.72rem; font-weight: 700; font-variant-numeric: tabular-nums; text-shadow: 0 0 2px rgb(0 0 0 / 35%); }
.fp-legend { list-style: none; padding: 0; margin: 0.4rem 0 0; display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; font-size: 0.72rem; }
.fp-legend li { display: inline-flex; align-items: center; gap: 0.3rem; }
.fp-legend i { width: 0.65rem; height: 0.65rem; display: inline-block; border-radius: 1px; }

.fp-takeaway { margin: 1.5rem 0 0; background: var(--fp-soft); border-left: 4px solid var(--fp-ink); padding: 0.7rem 1rem; font-size: 0.85rem; line-height: 1.5; }
.fp-takeaway--pending { color: var(--fp-muted); }
.fp-takeaway-head { display: block; font-size: 0.92rem; margin-bottom: 0.15rem; }
.fp-footer { margin-top: 1.25rem; border-top: 1px solid var(--fp-line); padding-top: 0.5rem; font-size: 0.68rem; line-height: 1.45; color: var(--fp-muted); }

/* Single A4 landscape opening page (10mm page margins → 277 × 190 mm). */
@media print {
  .first-page { color: #1b2430; border: 0; padding: 0; min-height: 186mm; display: flex; flex-direction: column; break-after: page; page-break-after: always; break-inside: avoid; font-size: 9pt; }
  .fp-header { flex-wrap: nowrap; padding-bottom: 3mm; }
  .fp-period { text-align: right; }
  .fp-title { font-size: 20pt; }
  .fp-eyebrow { font-size: 7.5pt; }
  .fp-period b { font-size: 12.5pt; }
  .fp-period span, .fp-website { font-size: 8pt; }
  .fp-kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4mm; margin-top: 5mm; }
  .fp-kpi { padding: 3mm 3.5mm; border-radius: 2.5mm; }
  .fp-kpi dt { font-size: 8.5pt; }
  .fp-kpi-value { font-size: 20pt; margin: 1mm 0 0.8mm; }
  .fp-kpi-note { font-size: 7.3pt; }
  .fp-charts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8mm; margin-top: 8mm; }
  .fp-card h2 { font-size: 11pt; }
  .fp-note { font-size: 7.5pt; margin-bottom: 2.5mm; }
  .fp-subhead { font-size: 7pt; margin: 2.5mm 0 1.5mm; }
  .fp-bars { gap: 3mm; }
  .fp-bar-row { grid-template-columns: 38mm minmax(0, 1fr); gap: 3mm; }
  .fp-bar-label { font-size: 9pt; }
  .fp-bar { height: 4.5mm; }
  .fp-bar-value { font-size: 8.5pt; }
  .fp-bar-sub, .fp-legend { font-size: 7.5pt; }
  .fp-stack { height: 5mm; }
  .fp-stack-seg { font-size: 8pt; }
  .fp-takeaway { margin-top: 7mm; font-size: 9pt; padding: 3mm 4.5mm; }
  .fp-takeaway--pending { display: none; }
  .fp-takeaway-head { font-size: 10pt; }
  .fp-footer { margin-top: auto; font-size: 6.8pt; padding-top: 2mm; }
  .first-page *, .first-page { --fp-ink: #1b2430; --fp-muted: #5b6676; --fp-line: #d6dce4; --fp-soft: #f3f6fa; }
  .fp-kpi--total { border-top-color: #1b2430 !important; }
  .fp-kpi--google { border-top-color: #2f6fdf !important; }
  .fp-kpi--meta { border-top-color: #e07b24 !important; }
  .fp-takeaway { background-color: #f3f6fa !important; border-left-color: #1b2430 !important; }
}
</style>
