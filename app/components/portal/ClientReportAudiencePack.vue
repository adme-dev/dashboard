<script setup lang="ts">
import type { AudiencePackModel } from '~/utils/clientReportAudiencePack'

defineProps<{ model: AudiencePackModel }>()
</script>

<template>
  <section class="audience-pack" aria-label="Audience and trend">
    <header class="audience-head">
      <p class="audience-eyebrow">
        Showroom demand and paid trajectory
      </p>
      <h2>What the month produced</h2>
    </header>

    <div v-if="model.tiles.length" class="audience-tiles">
      <article v-for="tile in model.tiles" :key="tile.key" class="audience-tile">
        <p class="audience-label">
          {{ tile.label }}
        </p>
        <p class="audience-value">
          {{ tile.value }}
        </p>
        <p v-if="tile.change" class="audience-change">
          {{ tile.change }}
        </p>
        <p v-if="tile.detail" class="audience-detail">
          {{ tile.detail }}
        </p>
      </article>
    </div>

    <div v-if="model.mix" class="audience-block">
      <h3>Paid investment mix</h3>
      <p class="audience-note">
        Share of {{ model.mix.totalLabel }}.
        <template v-if="model.mix.note">
          {{ model.mix.note }}
        </template>
      </p>
      <div class="mix-track" role="img" :aria-label="model.mix.segments.map(segment => `${segment.label} ${segment.shareLabel}`).join(', ')">
        <span
          v-for="segment in model.mix.segments"
          :key="segment.key"
          class="mix-segment"
          :style="{ width: segment.width, background: segment.tone }"
        />
      </div>
      <ul class="mix-legend">
        <li v-for="segment in model.mix.segments" :key="segment.key">
          <i :style="{ background: segment.tone }" />
          {{ segment.label }} {{ segment.valueLabel }}<template v-if="segment.shareLabel">
            · {{ segment.shareLabel }}
          </template>
        </li>
      </ul>
    </div>

    <div v-if="model.metaEfficiency" class="audience-block">
      <h3>Meta reach and landing pages</h3>
      <dl class="metric-row">
        <div v-if="model.metaEfficiency.reach">
          <dt>Reach</dt>
          <dd>{{ model.metaEfficiency.reach }}</dd>
        </div>
        <div v-if="model.metaEfficiency.linkClicks">
          <dt>Link clicks</dt>
          <dd>{{ model.metaEfficiency.linkClicks }}</dd>
        </div>
        <div v-if="model.metaEfficiency.landingPageViews">
          <dt>Landing-page views</dt>
          <dd>{{ model.metaEfficiency.landingPageViews }}</dd>
        </div>
        <div v-if="model.metaEfficiency.costPerLandingPageView">
          <dt>Cost per landing-page view</dt>
          <dd>{{ model.metaEfficiency.costPerLandingPageView }}</dd>
        </div>
      </dl>
      <p class="audience-note">
        Live Meta account totals for this dealer's campaigns. Reach is the period-unique account figure. Cost per landing-page view uses the live Meta spend from the same read.
      </p>
    </div>

    <div v-if="model.models" class="audience-block">
      <h3>Vehicle pages by model</h3>
      <p class="audience-note">
        {{ model.models.totalLabel }} with a model name on the page.
      </p>
      <ul class="hbar-list">
        <li v-for="bar in model.models.bars" :key="bar.key">
          <span class="hbar-label">{{ bar.label }}</span>
          <span class="hbar-track">
            <span class="hbar-fill" :style="{ width: bar.width, background: bar.tone }" />
          </span>
          <span class="hbar-value">{{ bar.valueLabel }}<template v-if="bar.shareLabel">
            · {{ bar.shareLabel }}
          </template></span>
        </li>
      </ul>
    </div>

    <div v-if="model.units" class="audience-block">
      <h3>Most-viewed stock</h3>
      <table class="audience-table">
        <thead>
          <tr>
            <th>Stock</th>
            <th>Vehicle</th>
            <th class="num">
              Vehicle pages
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="unit in model.units" :key="unit.stockRef">
            <td>{{ unit.stockRef }}</td>
            <td>{{ unit.label }}</td>
            <td class="num">
              {{ unit.views }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="model.attribution" class="audience-block">
      <h3>Where sessions started</h3>
      <p class="audience-note">
        {{ model.attribution.totalLabel }}, from the first page of each visit.
      </p>
      <ul class="hbar-list">
        <li v-for="bar in model.attribution.bars" :key="bar.key">
          <span class="hbar-label">{{ bar.label }}</span>
          <span class="hbar-track">
            <span class="hbar-fill" :style="{ width: bar.width, background: bar.tone }" />
          </span>
          <span class="hbar-value">{{ bar.valueLabel }}<template v-if="bar.shareLabel">
            · {{ bar.shareLabel }}
          </template></span>
        </li>
      </ul>
    </div>

    <div v-if="model.devices" class="audience-block">
      <h3>Mobile, desktop and tablet</h3>
      <ul class="hbar-list">
        <li v-for="bar in model.devices" :key="bar.key">
          <span class="hbar-label">{{ bar.label }}</span>
          <span class="hbar-track">
            <span class="hbar-fill" :style="{ width: bar.width, background: bar.tone }" />
          </span>
          <span class="hbar-value">{{ bar.valueLabel }}<template v-if="bar.shareLabel">
            · {{ bar.shareLabel }}
          </template></span>
        </li>
      </ul>
    </div>

    <div v-if="model.pixel" class="audience-block">
      <h3>Meta pixel showroom actions</h3>
      <p class="audience-note">
        {{ model.pixel.totalLabel }} actions on the dealer's pixel. These are Meta's counts, separate from website-tag taps and from CRM enquiries.
      </p>
      <dl class="metric-row">
        <div v-for="row in model.pixel.rows" :key="row.label">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </div>
      </dl>
    </div>

    <div v-if="model.trajectory" class="audience-block">
      <h3>Six-month paid trend</h3>
      <table class="audience-table">
        <thead>
          <tr>
            <th>Month</th>
            <th v-if="model.trajectory.currency" class="num">
              Google spend
            </th>
            <th v-if="model.trajectory.currency" class="num">
              Meta spend
            </th>
            <th v-if="model.trajectory.currency" class="num">
              Total spend
            </th>
            <th class="num">
              Google clicks
            </th>
            <th class="num">
              Meta clicks
            </th>
            <th v-if="model.trajectory.showLandingPageViews" class="num">
              Meta landing-page views
            </th>
            <th v-if="model.trajectory.showLandingPageViews && model.trajectory.currency" class="num">
              Cost per landing-page view
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in model.trajectory.rows" :key="row.month">
            <td>{{ row.month }}</td>
            <td v-if="model.trajectory.currency" class="num">
              {{ row.googleSpend }}
            </td>
            <td v-if="model.trajectory.currency" class="num">
              {{ row.metaSpend }}
            </td>
            <td v-if="model.trajectory.currency" class="num">
              {{ row.totalSpend }}
            </td>
            <td class="num">
              {{ row.googleClicks }}
            </td>
            <td class="num">
              {{ row.metaClicks }}
            </td>
            <td v-if="model.trajectory.showLandingPageViews" class="num">
              {{ row.landingPageViews }}
            </td>
            <td v-if="model.trajectory.showLandingPageViews && model.trajectory.currency" class="num">
              {{ row.costPerLandingPageView }}
            </td>
          </tr>
        </tbody>
      </table>
      <p class="audience-note">
        Spend and clicks are the stored daily totals. Landing-page views are included only when the live Meta read resolved for every month in the table.
      </p>
    </div>

    <div v-if="model.actions" class="audience-block">
      <h3>Next month</h3>
      <ul class="action-list">
        <li v-for="line in model.actions" :key="line">
          {{ line }}
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.audience-pack {
  break-inside: auto;
}

.audience-head {
  margin-bottom: 12px;
}

.audience-eyebrow {
  margin: 0;
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #475569;
  font-weight: 600;
}

.audience-head h2,
.audience-block h3 {
  margin: 2px 0 0;
  color: #0f172a;
}

.audience-head h2 { font-size: 18px; }
.audience-block h3 { font-size: 13px; }

.audience-tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 14px;
}

.audience-tile {
  break-inside: avoid;
  border: 1px solid #d6dee8;
  border-top: 3px solid #1e3a5f;
  padding: 8px 10px;
  background: #f8fafc;
}

.audience-label {
  margin: 0;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #475569;
}

.audience-value {
  margin: 2px 0;
  font-size: 18px;
  font-weight: 700;
  color: #0f172a;
}

.audience-change,
.audience-detail,
.audience-note {
  margin: 0;
  font-size: 10px;
  color: #334155;
}

.audience-block {
  break-inside: avoid;
  margin-top: 14px;
}

.mix-track {
  display: flex;
  height: 14px;
  width: 100%;
  background: #e2e8f0;
  margin: 6px 0;
}

.mix-segment {
  display: block;
  height: 100%;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.mix-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 11px;
}

.mix-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 4px;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.hbar-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}

.hbar-list li {
  display: grid;
  grid-template-columns: minmax(120px, 180px) 1fr auto;
  gap: 8px;
  align-items: center;
  margin-bottom: 4px;
  font-size: 11px;
}

.hbar-track {
  display: block;
  height: 10px;
  background: #e2e8f0;
}

.hbar-fill {
  display: block;
  height: 100%;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.hbar-value {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.metric-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin: 6px 0 0;
}

.metric-row div {
  min-width: 120px;
}

.metric-row dt {
  font-size: 10px;
  color: #475569;
}

.metric-row dd {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.audience-table {
  width: 100%;
  border-collapse: collapse;
  margin-top: 6px;
  font-size: 11px;
}

.audience-table th,
.audience-table td {
  border-bottom: 1px solid #e2e8f0;
  padding: 4px 6px;
  text-align: left;
  vertical-align: top;
}

.audience-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.action-list {
  margin: 6px 0 0;
  padding-left: 16px;
  font-size: 11px;
}

.action-list li + li {
  margin-top: 4px;
}

@media print {
  .audience-tiles {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
