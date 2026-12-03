<script setup lang="ts">
import { FIRST_PARTY_DEFINITIONS, NOT_AVAILABLE, type FirstPartyViewModel } from '~/utils/clientReportFirstParty'

const props = withDefaults(defineProps<{
  model: FirstPartyViewModel
  variant?: 'portal' | 'print'
  startDate?: string
  endDate?: string
}>(), {
  variant: 'portal',
  startDate: '',
  endDate: ''
})

const audiencesRoute = computed(() => {
  const qs = props.startDate && props.endDate
    ? `?startDate=${encodeURIComponent(props.startDate)}&endDate=${encodeURIComponent(props.endDate)}`
    : ''
  return `/portal/analytics/audiences${qs}`
})

// The client PDF shows only figures that resolved: unavailable rows, the
// "not reporting" status and notes explaining missing data are left out.
const isPrint = computed(() => props.variant === 'print')
const showStatus = computed(() => !isPrint.value || props.model.status !== 'unavailable')
const funnelRows = computed(() => isPrint.value ? props.model.funnel.filter(r => r.value !== NOT_AVAILABLE) : props.model.funnel)
const websiteFunnelRows = computed(() => funnelRows.value.filter(r => r.source === 'Website tag'))
const showFunnel = computed(() => funnelRows.value.length > 0)
const funnelNote = computed(() => isPrint.value ? null : props.model.funnelNote)

function barWidth(share: number | null): string {
  return share == null ? '0%' : `${Math.max(Math.min(share, 100), 0.5).toFixed(1)}%`
}
</script>

<template>
  <section
    id="website-shoppers"
    class="fpa"
    :class="[variant === 'print' ? 'fpa--print' : 'fpa--portal', `fpa--${model.status}`]"
    aria-labelledby="website-shoppers-title"
  >
    <header class="fpa-header">
      <div class="min-w-0">
        <p class="fpa-eyebrow">
          First-party website data
        </p>
        <h2 id="website-shoppers-title" class="fpa-title">
          Website shoppers &amp; campaign attribution
        </h2>
      </div>
      <div v-if="showStatus" class="fpa-status">
        <span class="fpa-badge">{{ model.statusLabel }}</span>
        <span v-if="model.coveredRange" class="fpa-range">{{ model.coveredRange }}</span>
      </div>
    </header>

    <p v-if="model.coverageNote && showStatus" class="fpa-notice" role="note">
      {{ model.coverageNote }}
    </p>

    <template v-if="model.status !== 'unavailable'">
      <dl class="fpa-tiles">
        <div v-for="tile in model.tiles" :key="tile.key" class="fpa-tile">
          <dt>
            <UTooltip v-if="variant === 'portal'" :text="FIRST_PARTY_DEFINITIONS[tile.key as keyof typeof FIRST_PARTY_DEFINITIONS]">
              <span tabindex="0">{{ tile.label }} ⓘ</span>
            </UTooltip><template v-else>
              {{ tile.label }}
            </template>
          </dt>
          <dd class="fpa-tile-value">
            {{ tile.value }}
          </dd>
          <dd class="fpa-tile-detail">
            {{ tile.detail }}
            <span v-if="variant === 'print'">{{ FIRST_PARTY_DEFINITIONS[tile.key as keyof typeof FIRST_PARTY_DEFINITIONS] }}</span>
          </dd>
        </div>
      </dl>

      <div class="fpa-grid">
        <div class="fpa-card">
          <h3>How page views were tagged</h3>
          <ul class="fpa-bars">
            <li v-for="row in model.tagging" :key="row.key" class="fpa-bar-row">
              <span class="fpa-bar-label">{{ row.label }}</span>
              <span class="fpa-bar-track" aria-hidden="true"><span class="fpa-bar" :class="`fpa-bar--${row.key}`" :style="{ width: barWidth(row.share) }" /></span>
              <span class="fpa-bar-value">{{ row.value }}<small v-if="row.shareLabel"> · {{ row.shareLabel }}</small></span>
            </li>
          </ul>
          <p v-if="model.taggingNote" class="fpa-note">
            {{ model.taggingNote }}
          </p>
        </div>

        <div class="fpa-card">
          <h3>Where visits came from</h3>
          <ul v-if="model.sources.length" class="fpa-bars">
            <li v-for="row in model.sources" :key="row.key" class="fpa-bar-row">
              <span class="fpa-bar-label">{{ row.label }}</span>
              <span class="fpa-bar-track" aria-hidden="true"><span class="fpa-bar fpa-bar--source" :style="{ width: barWidth(row.share) }" /></span>
              <span class="fpa-bar-value">{{ row.value }}<small v-if="row.shareLabel"> · {{ row.shareLabel }}</small></span>
            </li>
          </ul>
          <p v-else class="fpa-empty">
            No visits recorded in this period.
          </p>
          <p class="fpa-note">
            Visits by the first page of each visit. Ad clicks without UTM tags are shown by click ID.
          </p>
        </div>
      </div>

      <div v-if="model.behaviour.length" class="fpa-block">
        <h3>Website behaviour by first-touch channel</h3>
        <div class="fpa-table-wrap">
          <table class="fpa-table">
            <thead><tr><th>First recorded source</th><th>Visits</th><th>Vehicle views</th><th>Engaged visits</th><th>Phone taps</th><th>Form submits</th></tr></thead>
            <tbody>
              <tr v-for="row in model.behaviour" :key="row.channel">
                <th scope="row">
                  {{ row.channel }}
                </th><td>{{ row.visits }}</td><td>{{ row.vehicleViews }}</td><td>{{ row.engagedVisits }}</td><td>{{ row.phoneTaps }}</td><td>{{ row.formSubmits }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="model.campaigns.length" class="fpa-block">
        <h3>Tagged campaigns</h3>
        <div class="fpa-table-wrap">
          <table class="fpa-table">
            <thead>
              <tr>
                <th scope="col">
                  Campaign (utm_campaign)
                </th>
                <th scope="col">
                  Source / medium
                </th>
                <th scope="col" class="num">
                  Visits
                </th>
                <th scope="col" class="num">
                  Page views
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in model.campaigns" :key="`${row.campaign}|${row.sourceMedium}`">
                <td class="fpa-campaign">
                  {{ row.campaign }}
                </td>
                <td>{{ row.sourceMedium }}</td>
                <td class="num">
                  {{ row.sessions }}
                </td>
                <td class="num">
                  {{ row.pageViews }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <div v-if="showFunnel" class="fpa-block">
      <h3>From form submit to received enquiry</h3>
      <p v-if="model.compactFunnel" class="fpa-note">
        <span v-for="row in websiteFunnelRows" :key="row.key">{{ row.label }}: {{ row.value }} · </span>
        <template v-if="!isPrint">
          Confirmed intake unavailable.
        </template>A multi-step form can submit each step separately. Only steps containing an entered email or phone qualify as contact submits.
      </p>
      <div v-else class="fpa-table-wrap">
        <table class="fpa-table fpa-funnel">
          <thead>
            <tr>
              <th scope="col">
                Measure
              </th>
              <th scope="col" class="num">
                Count
              </th>
              <th scope="col" class="fpa-wide-only">
                Source
              </th>
              <th scope="col" class="fpa-def-col fpa-wide-only">
                What it counts
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in funnelRows" :key="row.key" :class="row.source === 'Lead intake' ? 'fpa-row-intake' : ''">
              <th scope="row">
                {{ row.label }}
                <span class="fpa-def-inline">{{ row.source }} · {{ row.definition }}</span>
              </th>
              <td class="num" :class="{ 'fpa-na': row.value === 'Not available' }">
                {{ row.value }}
              </td>
              <td class="fpa-wide-only fpa-nowrap">
                {{ row.source }}
              </td>
              <td class="fpa-def fpa-wide-only">
                {{ row.definition }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="funnelNote" class="fpa-note">
        {{ funnelNote }}
      </p>
    </div>

    <div v-if="model.customer360.enabled" class="fpa-block">
      <div class="fpa-block-head">
        <h3>Customer 360</h3>
        <UButton
          v-if="variant === 'portal' && model.customer360.enabled"
          :to="audiencesRoute"
          label="Personas & audiences"
          icon="i-lucide-arrow-up-right"
          size="xs"
          color="neutral"
          variant="outline"
        />
      </div>
      <div v-if="model.customer360.enabled" class="fpa-table-wrap">
        <table class="fpa-table">
          <thead>
            <tr>
              <th scope="col">
                Measure
              </th>
              <th scope="col" class="num">
                Profiles
              </th>
              <th scope="col" class="fpa-wide-only">
                Scope
              </th>
              <th scope="col" class="fpa-def-col fpa-wide-only">
                What it counts
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in model.customer360.rows" :key="row.key">
              <th scope="row">
                {{ row.label }}
                <span class="fpa-def-inline">{{ row.scope }} · {{ row.definition }}</span>
              </th>
              <td class="num">
                {{ row.value }}
              </td>
              <td class="fpa-wide-only fpa-nowrap">
                {{ row.scope }}
              </td>
              <td class="fpa-def fpa-wide-only">
                {{ row.definition }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="fpa-empty">
        {{ model.customer360.note }}
      </p>
    </div>

    <footer class="fpa-footer">
      <p v-for="(line, index) in model.footnotes" :key="index">
        {{ line }}
      </p>
    </footer>
  </section>
</template>

<style scoped>
.fpa {
  --fpa-ink: var(--ui-text-highlighted);
  --fpa-muted: var(--ui-text-muted);
  --fpa-line: var(--ui-border);
  --fpa-soft: var(--ui-bg-elevated);
  --fpa-track: var(--ui-bg-accented);
  color: var(--fpa-ink);
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.fpa--print {
  --fpa-ink: #1b2430;
  --fpa-muted: #5b6676;
  --fpa-line: #d6dce4;
  --fpa-soft: #f3f6fa;
  --fpa-track: #edf1f5;
  font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  background: #fff;
}
.fpa--portal { border: 1px solid var(--fpa-line); border-radius: 0.5rem; padding: 1rem; }
@media (min-width: 640px) { .fpa--portal { padding: 1.5rem; } }

.fpa-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 0.5rem 1.5rem; border-bottom: 2px solid var(--fpa-ink); padding-bottom: 0.6rem; }
.fpa-eyebrow { margin: 0; font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--fpa-muted); }
.fpa-title { margin: 0.15rem 0 0; font-size: 1.3rem; line-height: 1.2; font-weight: 700; }
.fpa-status { display: flex; flex-direction: column; gap: 0.15rem; }
@media (min-width: 640px) { .fpa-status { align-items: flex-end; text-align: right; } }
.fpa-badge { align-self: flex-start; font-size: 0.72rem; font-weight: 700; border: 1px solid var(--fpa-line); border-radius: 999px; padding: 0.1rem 0.55rem; }
@media (min-width: 640px) { .fpa-badge { align-self: flex-end; } }
.fpa--unavailable .fpa-badge { border-color: #c2410c; color: #c2410c; }
.fpa--partial .fpa-badge { border-color: #b45309; color: #b45309; }
.fpa-range { font-size: 0.75rem; color: var(--fpa-muted); }
.fpa-notice { margin: 0.9rem 0 0; background: var(--fpa-soft); border-left: 4px solid #b45309; padding: 0.6rem 0.9rem; font-size: 0.85rem; line-height: 1.45; }
.fpa--unavailable .fpa-notice { border-left-color: #c2410c; }

.fpa-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; margin: 1rem 0 0; }
@media (min-width: 768px) { .fpa-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 1024px) { .fpa-tiles { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
.fpa-tile { border: 1px solid var(--fpa-line); border-top: 3px solid var(--fpa-ink); border-radius: 0.45rem; padding: 0.6rem 0.75rem; min-width: 0; }
.fpa-tile dt { font-size: 0.78rem; font-weight: 600; color: var(--fpa-muted); }
.fpa-tile-value { margin: 0.15rem 0 0.1rem; font-size: 1.45rem; line-height: 1.15; font-weight: 700; font-variant-numeric: tabular-nums; }
.fpa-tile-detail { margin: 0; font-size: 0.7rem; line-height: 1.35; color: var(--fpa-muted); }

.fpa-grid { display: grid; grid-template-columns: 1fr; gap: 1.25rem; margin-top: 1.25rem; }
@media (min-width: 1024px) { .fpa-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2rem; } }
.fpa-card, .fpa-block { min-width: 0; }
.fpa-block { margin-top: 1.25rem; }
.fpa h3 { margin: 0 0 0.5rem; font-size: 0.95rem; font-weight: 700; break-after: avoid; }
.fpa-block-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 0.5rem; }
.fpa-block-head h3 { margin: 0; }

.fpa-bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.45rem; }
.fpa-bar-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "label value" "track track"; gap: 0.15rem 0.6rem; align-items: center; }
@media (min-width: 640px) { .fpa-bar-row { grid-template-columns: 11rem minmax(0, 1fr) 7.5rem; grid-template-areas: "label track value"; } }
.fpa-bar-label { grid-area: label; font-size: 0.8rem; font-weight: 600; overflow-wrap: anywhere; }
.fpa-bar-track { grid-area: track; display: block; height: 0.75rem; background: var(--fpa-track); border-radius: 0.2rem; overflow: hidden; }
.fpa-bar { display: block; height: 100%; background: #475569; border-radius: 0.2rem; }
.fpa-bar--utm { background: #2f6fdf; }
.fpa-bar--clickId { background: #e07b24; }
.fpa-bar--overlap { background: #8b5cf6; }
.fpa-bar--either { background: #1b2430; }
.fpa-bar--source { background: #2f6fdf; }
.fpa-bar-value { grid-area: value; font-size: 0.8rem; font-weight: 700; font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.fpa-bar-value small { font-weight: 500; color: var(--fpa-muted); }

.fpa-table-wrap { overflow-x: auto; }
.fpa-table { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
.fpa-table th, .fpa-table td { text-align: left; padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--fpa-line); vertical-align: top; }
.fpa-table thead th { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fpa-muted); font-weight: 700; }
.fpa-table tbody th { font-weight: 600; white-space: nowrap; }
.fpa-table .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.fpa-table tr { break-inside: avoid; }
.fpa-campaign { overflow-wrap: anywhere; min-width: 12rem; }
.fpa-def { color: var(--fpa-muted); font-size: 0.74rem; line-height: 1.4; min-width: 16rem; }
.fpa-nowrap { white-space: nowrap; }
.fpa-def-inline { display: block; margin-top: 0.2rem; font-weight: 400; white-space: normal; color: var(--fpa-muted); font-size: 0.72rem; line-height: 1.4; }
@media (max-width: 639px) {
  .fpa-wide-only { display: none; }
  .fpa-table tbody th { white-space: normal; }
}
@media (min-width: 640px) { .fpa-def-inline { display: none; } }
.fpa-na { color: var(--fpa-muted); font-weight: 500; }
.fpa-row-intake th, .fpa-row-intake td { background: var(--fpa-soft); }
.fpa-funnel tbody tr:nth-child(4) th, .fpa-funnel tbody tr:nth-child(4) td { border-top: 2px solid var(--fpa-ink); }

.fpa-note { margin: 0.45rem 0 0; font-size: 0.72rem; line-height: 1.45; color: var(--fpa-muted); }
.fpa-empty { margin: 0; font-size: 0.82rem; color: var(--fpa-muted); border: 1px dashed var(--fpa-line); border-radius: 0.4rem; padding: 0.7rem; }
.fpa-footer { margin-top: 1.1rem; border-top: 1px solid var(--fpa-line); padding-top: 0.45rem; font-size: 0.68rem; line-height: 1.45; color: var(--fpa-muted); }
.fpa-footer p { margin: 0; }

@media print {
  .fpa { color: #1b2430; border: 0; padding: 0; font-size: 8.5pt; }
  .fpa *, .fpa { --fpa-ink: #1b2430; --fpa-muted: #5b6676; --fpa-line: #d6dce4; --fpa-soft: #f3f6fa; --fpa-track: #edf1f5; }
  .fpa-title { font-size: 15pt; }
  .fpa-header { flex-wrap: nowrap; }
  .fpa-status { align-items: flex-end; text-align: right; }
  .fpa-badge { align-self: flex-end; }
  .fpa-notice { font-size: 8.5pt; background-color: #f3f6fa !important; }
  .fpa-tiles { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 3mm; margin-top: 4mm; }
  .fpa-tile { padding: 2.2mm 2.8mm; break-inside: avoid; }
  .fpa-tile-value { font-size: 15pt; }
  .fpa-tile dt { font-size: 7.8pt; }
  .fpa-tile-detail { font-size: 6.8pt; }
  .fpa-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7mm; margin-top: 5mm; break-inside: avoid; }
  .fpa-bar-row { grid-template-columns: 40mm minmax(0, 1fr) 27mm; grid-template-areas: "label track value"; }
  .fpa-bar-label, .fpa-bar-value { font-size: 7.8pt; }
  .fpa-bar-track { height: 3mm; background-color: #edf1f5 !important; }
  .fpa-bar--utm { background-color: #2f6fdf !important; }
  .fpa-bar--clickId { background-color: #e07b24 !important; }
  .fpa-bar--overlap { background-color: #8b5cf6 !important; }
  .fpa-bar--either { background-color: #1b2430 !important; }
  .fpa-bar--source { background-color: #2f6fdf !important; }
  .fpa-block { margin-top: 5mm; break-inside: avoid; page-break-inside: avoid; }
  .fpa h3 { font-size: 10pt; }
  .fpa-table-wrap { overflow: visible; }
  .fpa-table { font-size: 7.6pt; table-layout: auto; }
  .fpa-table thead { display: table-header-group; }
  .fpa-table th, .fpa-table td { padding: 1.2mm 1.6mm; }
  .fpa-def { font-size: 7pt; min-width: 0; }
  .fpa-wide-only { display: table-cell !important; }
  .fpa-def-inline { display: none !important; }
  .fpa-campaign { min-width: 0; }
  .fpa-row-intake th, .fpa-row-intake td { background-color: #f3f6fa !important; }
  .fpa-note, .fpa-footer { font-size: 6.8pt; }
}
</style>
