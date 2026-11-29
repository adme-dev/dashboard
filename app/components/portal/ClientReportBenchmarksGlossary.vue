<script setup lang="ts">
interface BenchmarkState {
  published: boolean
  vintage: string | null
  owner: string | null
  sourceCitation: string | null
  statusMessage: string
  legacySeedExclusionNote: string
  requiredFromGarrix: string[]
}

interface GlossaryItem {
  term: string
  category: string
  definition: string
  formulaOrSource: string
  notes: string
}

const props = defineProps<{
  benchmarks: BenchmarkState
  glossary: GlossaryItem[]
  glossaryCsvUrl: string
}>()

const ALL_CATEGORIES = '__all__'
const selectedCategory = ref<string>(ALL_CATEGORIES)
const search = ref('')

const categoryOptions = computed(() => {
  const unique = Array.from(new Set(props.glossary.map(item => item.category)))
  return [
    { label: 'All categories', value: ALL_CATEGORIES },
    ...unique.map(cat => ({ label: cat, value: cat }))
  ]
})

const filteredGlossary = computed(() => {
  const q = search.value.trim().toLowerCase()
  return props.glossary.filter((item) => {
    if (selectedCategory.value !== ALL_CATEGORIES && item.category !== selectedCategory.value) return false
    if (q) {
      const hay = `${item.term} ${item.category} ${item.definition} ${item.formulaOrSource} ${item.notes}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const glossaryColumns = [
  { accessorKey: 'term', header: 'Metric / term' },
  { accessorKey: 'category', header: 'Category' },
  { accessorKey: 'definition', header: 'Client-friendly definition' },
  { accessorKey: 'formulaOrSource', header: 'Formula / system of record' },
  { accessorKey: 'notes', header: 'Reporting notes' }
]
</script>

<template>
  <section id="benchmarks-glossary" class="space-y-5 rounded-lg border border-default p-4 sm:p-6">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-lg font-semibold text-default">
            Benchmarks &amp; Glossary
          </h2>
          <UBadge color="warning" variant="subtle" size="sm">
            Benchmarks awaiting cited vintage
          </UBadge>
        </div>
        <p class="mt-1 text-xs text-muted">
          Dated Australian automotive benchmarks (published only once source-cited) and client-friendly metric definitions.
        </p>
      </div>
      <UButton
        :to="glossaryCsvUrl"
        external
        label="Glossary CSV"
        icon="i-lucide-download"
        variant="outline"
        color="neutral"
        size="sm"
        class="print:hidden"
      />
    </div>

    <!-- Benchmarks publication status -->
    <UAlert
      color="warning"
      variant="subtle"
      title="Australian automotive benchmarks not yet published"
    >
      <template #description>
        <p class="text-sm">
          {{ benchmarks.statusMessage }}
        </p>
      </template>
    </UAlert>

    <!-- Metric glossary -->
    <div class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-default">
          Metric glossary
        </h3>
        <div class="flex flex-wrap items-center gap-2 print:hidden">
          <UInput
            v-model="search"
            placeholder="Filter glossary terms…"
            icon="i-lucide-search"
            size="sm"
            class="w-56"
          />
          <USelectMenu
            v-model="selectedCategory"
            :items="categoryOptions"
            value-key="value"
            size="sm"
            class="w-48"
          />
        </div>
      </div>

      <UTable
        :columns="glossaryColumns"
        :data="filteredGlossary"
        empty="No glossary terms match your filter."
      />
    </div>
  </section>
</template>
