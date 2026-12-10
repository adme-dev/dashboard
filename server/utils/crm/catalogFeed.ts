import { queryOne, transaction } from '~~/server/utils/db'
import { decryptToken } from '~~/server/utils/tokenCrypto'
import {
  normalizeProductIdentifier,
  type ProductIdentifierType
} from '~~/server/utils/leads/leadProductInterest'

export type CatalogFeedFormat = 'json' | 'csv'
export type CatalogFieldMapping = Partial<Record<
  | 'source_product_id' | 'sku' | 'stock_id' | 'vin' | 'name' | 'product_type'
  | 'availability' | 'price' | 'currency' | 'product_url' | 'primary_image_url'
  | 'source_updated_at' | 'seller_id' | 'sale_status' | 'listing_type' | 'make'
  | 'model' | 'color' | 'merchant_offer_id' | 'build_year' | 'odometer_reading'
  | 'odometer_unit' | 'body_style' | 'series' | 'badge' | 'description',
  string
>>

export interface CatalogFeedGovernance {
  default_availability?: 'available'
  default_sale_status?: 'For Sale'
  default_currency?: string
  default_odometer_unit?: 'KM' | 'MILES'
  product_url_template?: string
}

export type SupabaseCatalogRequiredField
  = | 'source_product_id'
    | 'stock_id'
    | 'vin'
    | 'name'
    | 'price'
    | 'currency'
    | 'product_url'
    | 'primary_image_url'
    | 'color'
    | 'merchant_offer_id'

export interface SupabaseCatalogSelection {
  seller_ids: string[]
  sale_statuses: string[]
  makes?: string[]
  listing_types: string[]
  required_fields: SupabaseCatalogRequiredField[]
  excluded_source_product_ids?: string[]
  default_currency?: string
  color_overrides?: Record<string, string>
  product_url_template?: string
}

export type SupabaseCatalogExclusionReason
  = | 'SOURCE_PRODUCT_EXCLUDED'
    | 'SELLER_NOT_SELECTED'
    | 'SALE_STATUS_NOT_SELECTED'
    | 'MAKE_NOT_SELECTED'
    | 'LISTING_TYPE_NOT_SELECTED'
    | 'REQUIRED_FIELD_MISSING'

export interface SupabaseCatalogExcludedRow {
  sourceProductId: string | null
  reason: SupabaseCatalogExclusionReason
  field?: SupabaseCatalogRequiredField
}

export interface CatalogSourceRow {
  id: string
  client_id: string
  source_type: string
  status: 'active' | 'paused' | 'error' | 'disconnected'
  feed_url: string | null
  feed_format: CatalogFeedFormat
  item_path: string | null
  field_mapping: CatalogFieldMapping | null
  connection_config: Record<string, unknown> | null
  secret_encrypted: Uint8Array | null
  secret_iv: Uint8Array | null
}

interface NormalizedCatalogItem {
  source_product_id: string
  sku: string | null
  stock_id: string | null
  vin: string | null
  name: string
  product_type: string
  availability: 'available' | 'reserved' | 'sold' | 'removed' | 'unknown'
  price: number | null
  currency: string | null
  product_url: string | null
  primary_image_url: string | null
  attributes: Record<string, string | number | boolean | null>
  source_updated_at: string | null
}

interface SqlClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows?: Array<Record<string, unknown>>, rowCount?: number }>
}

interface CatalogSyncDeps {
  fetch: typeof globalThis.fetch
  queryOne: typeof queryOne
  transaction: <T>(callback: (db: SqlClient) => Promise<T>) => Promise<T>
  loadRows?: (source: CatalogSourceRow) => Promise<{
    rows: Array<Record<string, unknown>>
    hasPaginationOverlap: boolean
  }>
}

export const catalogSyncAttemptedTodaySql = `EXISTS (
  SELECT 1 FROM crm_catalog_sync_runs run
  WHERE run.client_id = source.client_id AND run.catalog_source_id = source.id
    AND run.started_at >= (date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
)`
export type CatalogSyncResult = { runId: string, fetched: number, upserted: number, removed: number }

const DEFAULT_DEPS: CatalogSyncDeps = {
  fetch: globalThis.fetch,
  queryOne,
  transaction: transaction as CatalogSyncDeps['transaction']
}

const MAX_FEED_BYTES = 8 * 1024 * 1024
const MAX_ITEMS = 10_000
const PRIVATE_HOST_RE = /^(?:localhost$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|169\.254\.|0\.0\.0\.0$|::1$|::ffff:|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:)/i
const SECRET_QUERY_RE = /(?:token|secret|password|signature|api[_-]?key|authorization|auth)/i

const FIELD_ALIASES: Record<keyof CatalogFieldMapping, string[]> = {
  source_product_id: ['source_product_id', 'id', 'vehicle_id', 'product_id'],
  sku: ['sku', 'product_sku'],
  stock_id: ['stock_id', 'stock_number', 'stock_no', 'vehicle_stock_number'],
  vin: ['vin', 'vehicle_vin'],
  name: ['name', 'title', 'vehicle_name'],
  product_type: ['product_type', 'type', 'category'],
  availability: ['availability', 'status', 'stock_status'],
  price: ['price', 'drive_away_price', 'sale_price', 'dap_price', 'egc_price'],
  currency: ['currency', 'currency_code'],
  product_url: ['product_url', 'url', 'vehicle_url', 'detail_url'],
  primary_image_url: ['primary_image_url', 'image_url', 'image', 'thumbnail_url'],
  source_updated_at: ['source_updated_at', 'updated_at', 'modified_at'],
  seller_id: ['seller_id', 'sellerId', 'dealer_id', 'dealerId', 'seller_ref'],
  sale_status: ['sale_status', 'saleStatus', 'vehicle_status', 'lifecycle_status', 'status'],
  listing_type: ['listing_type', 'listingType', 'condition', 'stock_type', 'stockType'],
  make: ['make', 'manufacturer'],
  model: ['model'],
  color: [
    'color', 'colour', 'exterior_color', 'exterior_colour',
    'exterior_colour_name', 'exterior_colour_generic'
  ],
  merchant_offer_id: ['merchant_offer_id', 'offer_id', 'offerId'],
  build_year: ['build_year', 'release_year', 'release_date_year', 'year'],
  odometer_reading: ['odometer_reading', 'mileage', 'kms', 'kilometres'],
  odometer_unit: ['odometer_unit', 'mileage_unit'],
  body_style: ['body_style', 'body_type'],
  series: ['series', 'trim'],
  badge: ['badge'],
  description: ['description', 'comments']
}

const SUPABASE_SELECTION_KEYS = new Set([
  'seller_ids', 'sale_statuses', 'makes', 'listing_types', 'required_fields',
  'excluded_source_product_ids', 'default_currency', 'color_overrides', 'product_url_template'
])
const CATALOG_GOVERNANCE_KEYS = new Set([
  'default_availability', 'default_sale_status', 'default_currency',
  'default_odometer_unit', 'product_url_template'
])
const SUPABASE_REQUIRED_FIELDS = new Set<SupabaseCatalogRequiredField>([
  'source_product_id', 'stock_id', 'vin', 'name', 'price', 'currency',
  'product_url', 'primary_image_url', 'color', 'merchant_offer_id'
])

export class CatalogFeedError extends Error {
  constructor(message: string, public readonly statusCode = 422) {
    super(message)
    this.name = 'CatalogFeedError'
  }
}

function strictSelectionStrings(value: unknown, field: string, required: boolean): string[] {
  if (!Array.isArray(value)) {
    if (!required && value === undefined) return []
    throw new CatalogFeedError(`Supabase selection ${field} must be an array`)
  }
  const output = [...new Set(value.map((item) => {
    if (typeof item !== 'string' || !item.trim() || item.length > 255) {
      throw new CatalogFeedError(`Supabase selection ${field} contains an invalid value`)
    }
    return item.trim()
  }))].sort()
  if (required && !output.length) throw new CatalogFeedError(`Supabase selection ${field} is required`)
  return output
}

function normalizeColorOverrides(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CatalogFeedError('Supabase selection color_overrides must be an object')
  }
  const entries = Object.entries(value)
  if (entries.length > 1000) {
    throw new CatalogFeedError('Supabase selection color_overrides exceeds 1000 entries')
  }
  const normalized: Record<string, string> = {}
  for (const [stockId, color] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    const key = stockId.trim().toLowerCase()
    if (!key || key.length > 255 || typeof color !== 'string' || !color.trim() || color.length > 255) {
      throw new CatalogFeedError('Supabase selection color_overrides contains an invalid value')
    }
    normalized[key] = color.trim()
  }
  return normalized
}

function normalizeProductUrlTemplate(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw new CatalogFeedError('Supabase selection product_url_template is invalid')
  }
  const template = value.trim()
  const placeholders = template.match(/\{[^}]+\}/g) || []
  const allowed = new Set(['{source_product_id}', '{stock_id}', '{name_slug}'])
  if (
    placeholders.some(placeholder => !allowed.has(placeholder))
    || (!template.includes('{source_product_id}') && !template.includes('{stock_id}'))
  ) {
    throw new CatalogFeedError('Supabase selection product_url_template contains unsupported placeholders')
  }
  try {
    validateCatalogFeedUrl(template.replace(/\{[^}]+\}/g, 'sample'))
  } catch {
    throw new CatalogFeedError('Supabase selection product_url_template must be a safe public HTTPS URL')
  }
  return template
}

function normalizeDefaultCurrency(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value.trim())) {
    throw new CatalogFeedError('Supabase selection default_currency must be a three-letter currency code')
  }
  return value.trim().toUpperCase()
}

function normalizeCatalogFeedGovernance(value: unknown): CatalogFeedGovernance {
  if (value === undefined || value === null) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CatalogFeedError('Catalog feed governance must be an object')
  }
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => !CATALOG_GOVERNANCE_KEYS.has(key))) {
    throw new CatalogFeedError('Catalog feed governance contains an unsupported field')
  }
  const defaultAvailability = input.default_availability
  const defaultSaleStatus = input.default_sale_status
  const defaultOdometerUnit = input.default_odometer_unit
  if (defaultAvailability !== undefined && defaultAvailability !== 'available') {
    throw new CatalogFeedError('Catalog feed default_availability is invalid')
  }
  if (defaultSaleStatus !== undefined && defaultSaleStatus !== 'For Sale') {
    throw new CatalogFeedError('Catalog feed default_sale_status is invalid')
  }
  if (defaultOdometerUnit !== undefined && !['KM', 'MILES'].includes(String(defaultOdometerUnit))) {
    throw new CatalogFeedError('Catalog feed default_odometer_unit is invalid')
  }
  const defaultCurrency = normalizeDefaultCurrency(input.default_currency)
  const productUrlTemplate = normalizeProductUrlTemplate(input.product_url_template)
  return {
    ...(defaultAvailability ? { default_availability: defaultAvailability as 'available' } : {}),
    ...(defaultSaleStatus ? { default_sale_status: defaultSaleStatus as 'For Sale' } : {}),
    ...(defaultCurrency ? { default_currency: defaultCurrency } : {}),
    ...(defaultOdometerUnit ? { default_odometer_unit: defaultOdometerUnit as 'KM' | 'MILES' } : {}),
    ...(productUrlTemplate ? { product_url_template: productUrlTemplate } : {})
  }
}

export function normalizeSupabaseCatalogSelection(value: unknown): SupabaseCatalogSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CatalogFeedError('Supabase selection is required')
  }
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => !SUPABASE_SELECTION_KEYS.has(key))) {
    throw new CatalogFeedError('Supabase selection contains an unsupported field')
  }
  const requiredFields = strictSelectionStrings(input.required_fields, 'required_fields', true)
  if (requiredFields.some(field => !SUPABASE_REQUIRED_FIELDS.has(field as SupabaseCatalogRequiredField))) {
    throw new CatalogFeedError('Supabase selection contains an unsupported required field')
  }
  const makes = strictSelectionStrings(input.makes, 'makes', false)
  const excludedSourceProductIds = strictSelectionStrings(
    input.excluded_source_product_ids,
    'excluded_source_product_ids',
    false
  )
  const defaultCurrency = normalizeDefaultCurrency(input.default_currency)
  const colorOverrides = normalizeColorOverrides(input.color_overrides)
  const productUrlTemplate = normalizeProductUrlTemplate(input.product_url_template)
  return {
    seller_ids: strictSelectionStrings(input.seller_ids, 'seller_ids', true),
    sale_statuses: strictSelectionStrings(input.sale_statuses, 'sale_statuses', true),
    ...(makes.length ? { makes } : {}),
    listing_types: strictSelectionStrings(input.listing_types, 'listing_types', true),
    required_fields: requiredFields as SupabaseCatalogRequiredField[],
    ...(excludedSourceProductIds.length ? { excluded_source_product_ids: excludedSourceProductIds } : {}),
    ...(defaultCurrency ? { default_currency: defaultCurrency } : {}),
    ...(Object.keys(colorOverrides).length ? { color_overrides: colorOverrides } : {}),
    ...(productUrlTemplate ? { product_url_template: productUrlTemplate } : {})
  }
}

function privateHost(hostname: string): boolean {
  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
  return PRIVATE_HOST_RE.test(bare)
}

export function validateCatalogFeedUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CatalogFeedError('Feed URL is required')
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new CatalogFeedError('Feed URL is invalid')
  }
  if (url.protocol !== 'https:') throw new CatalogFeedError('Feed URL must use HTTPS')
  if (url.username || url.password) {
    throw new CatalogFeedError('Feed URL credentials are not allowed')
  }
  if (privateHost(url.hostname)) {
    throw new CatalogFeedError('Private and loopback feed hosts are not allowed')
  }
  for (const key of url.searchParams.keys()) {
    if (SECRET_QUERY_RE.test(key)) {
      throw new CatalogFeedError('Feed credentials must use an encrypted credential profile')
    }
  }
  url.hash = ''
  return url.toString()
}

export function validateSupabaseProjectUrl(value: unknown): string {
  const validated = validateCatalogFeedUrl(value)
  const url = new URL(validated)
  if (url.search) throw new CatalogFeedError('Supabase project URL must not contain query parameters')
  return `${url.origin}/`
}

function directSupabaseColumn(
  mapping: CatalogFieldMapping,
  field: keyof CatalogFieldMapping
): string {
  const column = mapping[field] || FIELD_ALIASES[field][0]
  if (!column || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) {
    throw new CatalogFeedError(`Supabase ${field} mapping must be a direct column`)
  }
  return column
}

function postgrestFilter(values: string[]): string {
  if (values.length === 1) return `eq.${values[0]}`
  return `in.(${values.map(value => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')})`
}

export function buildSupabaseCatalogPageUrl(
  source: CatalogSourceRow,
  offset: number,
  limit: number
): URL {
  const table = textValue(source.connection_config?.table, 128)
  if (!table || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
    throw new CatalogFeedError('Supabase table is invalid')
  }
  const selection = normalizeSupabaseCatalogSelection(source.connection_config?.selection)
  const mapping = source.field_mapping ?? {}
  const url = new URL(`/rest/v1/${encodeURIComponent(table)}`, validateSupabaseProjectUrl(source.feed_url))
  url.searchParams.set('select', '*')
  url.searchParams.set(
    directSupabaseColumn(mapping, 'seller_id'),
    postgrestFilter(selection.seller_ids)
  )
  url.searchParams.set(
    directSupabaseColumn(mapping, 'sale_status'),
    postgrestFilter(selection.sale_statuses)
  )
  if (selection.makes?.length) {
    url.searchParams.set(directSupabaseColumn(mapping, 'make'), postgrestFilter(selection.makes))
  }
  url.searchParams.set(
    directSupabaseColumn(mapping, 'listing_type'),
    postgrestFilter(selection.listing_types)
  )
  url.searchParams.set('order', `${directSupabaseColumn(mapping, 'source_product_id')}.asc`)
  url.searchParams.set('limit', String(limit))
  url.searchParams.set('offset', String(offset))
  return url
}

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"'
        index++
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      row.push(field)
      field = ''
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index++
      row.push(field)
      if (row.some(value => value.length)) rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  row.push(field)
  if (row.some(value => value.length)) rows.push(row)
  if (!rows.length) return []

  const headers = rows[0]!.map(value => value.trim())
  return rows.slice(1).map(values => Object.fromEntries(
    headers.map((header, index) => [header, values[index] ?? ''])
  ))
}

function pathValue(value: unknown, path: string): unknown {
  return path.split('.').filter(Boolean).reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined
    return (current as Record<string, unknown>)[segment]
  }, value)
}

export function parseCatalogFeed(
  text: string,
  format: CatalogFeedFormat,
  itemPath?: string | null
): Array<Record<string, unknown>> {
  if (format === 'csv') return parseCsv(text)

  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new CatalogFeedError('Feed returned invalid JSON')
  }
  const selected = itemPath
    ? pathValue(payload, itemPath)
    : Array.isArray(payload)
      ? payload
      : ['items', 'products', 'vehicles', 'data', 'results']
          .map(key => pathValue(payload, key))
          .find(Array.isArray)
  if (!Array.isArray(selected)) {
    throw new CatalogFeedError('JSON feed must contain an item array')
  }
  return selected.filter(item => item && typeof item === 'object' && !Array.isArray(item)) as Array<Record<string, unknown>>
}

function mappedValue(
  item: Record<string, unknown>,
  field: keyof CatalogFieldMapping,
  mapping: CatalogFieldMapping
): unknown {
  const paths = [...new Set([
    ...(mapping[field] ? [mapping[field]!] : []),
    ...FIELD_ALIASES[field]
  ])]
  for (const path of paths) {
    const rawValue = pathValue(item, path)
    const value = Array.isArray(rawValue) && rawValue.length === 1
      && ['string', 'number', 'boolean'].includes(typeof rawValue[0])
      ? rawValue[0]
      : rawValue
    if (value !== undefined && value !== null && value !== '') return value
  }
  return undefined
}

function comparableValue(value: unknown): string {
  return textValue(value, 512)?.toLowerCase() ?? ''
}

function setPathValue(row: Record<string, unknown>, path: string, value: string): Record<string, unknown> {
  const segments = path.split('.').filter(Boolean)
  const copy: Record<string, unknown> = { ...row }
  let cursor = copy
  for (const segment of segments.slice(0, -1)) {
    const existing = cursor[segment]
    const nested = existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {}
    cursor[segment] = nested
    cursor = nested
  }
  cursor[segments.at(-1) || path] = value
  return copy
}

function slugValue(value: unknown): string {
  return textValue(value, 512)?.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || ''
}

function rowWithGovernedValues(
  row: Record<string, unknown>,
  selection: CatalogFeedGovernance & Pick<SupabaseCatalogSelection, 'color_overrides'>,
  mapping: CatalogFieldMapping
): Record<string, unknown> {
  let governed = row
  if (mappedValue(governed, 'availability', mapping) === undefined && selection.default_availability) {
    governed = setPathValue(governed, mapping.availability || 'availability', selection.default_availability)
  }
  if (mappedValue(governed, 'sale_status', mapping) === undefined && selection.default_sale_status) {
    governed = setPathValue(governed, mapping.sale_status || 'sale_status', selection.default_sale_status)
  }
  if (mappedValue(governed, 'currency', mapping) === undefined && selection.default_currency) {
    governed = setPathValue(governed, mapping.currency || 'currency', selection.default_currency)
  }
  if (mappedValue(governed, 'color', mapping) === undefined) {
    const stockId = comparableValue(mappedValue(governed, 'stock_id', mapping))
    const override = stockId ? selection.color_overrides?.[stockId] : undefined
    if (override) governed = setPathValue(governed, mapping.color || 'color', override)
  }
  if (mappedValue(governed, 'product_url', mapping) === undefined && selection.product_url_template) {
    const sourceProductId = textValue(mappedValue(governed, 'source_product_id', mapping), 512) || ''
    const stockId = textValue(mappedValue(governed, 'stock_id', mapping), 512) || ''
    const nameSlug = slugValue(mappedValue(governed, 'name', mapping))
    const productUrl = selection.product_url_template
      .replaceAll('{source_product_id}', encodeURIComponent(sourceProductId))
      .replaceAll('{stock_id}', encodeURIComponent(stockId))
      .replaceAll('{name_slug}', nameSlug)
    governed = setPathValue(governed, mapping.product_url || 'product_url', productUrl)
  }
  if (mappedValue(governed, 'merchant_offer_id', mapping) === undefined) {
    const stockId = textValue(mappedValue(governed, 'stock_id', mapping), 47)
    if (stockId) {
      governed = setPathValue(
        governed,
        mapping.merchant_offer_id || 'merchant_offer_id',
        `XF-${stockId}`
      )
    }
  }
  if (mappedValue(governed, 'odometer_unit', mapping) === undefined && selection.default_odometer_unit) {
    governed = setPathValue(governed, mapping.odometer_unit || 'odometer_unit', selection.default_odometer_unit)
  }
  return governed
}

export function applySupabaseCatalogSelection(
  rows: Array<Record<string, unknown>>,
  selection: SupabaseCatalogSelection,
  mapping: CatalogFieldMapping = {}
): { included: Array<Record<string, unknown>>, excluded: SupabaseCatalogExcludedRow[] } {
  const sellers = new Set(selection.seller_ids.map(value => value.toLowerCase()))
  const saleStatuses = new Set(selection.sale_statuses.map(value => value.toLowerCase()))
  const makes = new Set((selection.makes ?? []).map(value => value.toLowerCase()))
  const listingTypes = new Set(selection.listing_types.map(value => value.toLowerCase()))
  const excludedSourceProductIds = new Set(
    (selection.excluded_source_product_ids ?? []).map(value => value.toLowerCase())
  )
  const included: Array<Record<string, unknown>> = []
  const excluded: SupabaseCatalogExcludedRow[] = []

  for (const rawRow of rows) {
    const row = rowWithGovernedValues(rawRow, selection, mapping)
    const sourceProductId = textValue(mappedValue(row, 'source_product_id', mapping), 512)
    let reason: SupabaseCatalogExcludedRow | null = null
    if (sourceProductId && excludedSourceProductIds.has(sourceProductId.toLowerCase())) {
      reason = { sourceProductId, reason: 'SOURCE_PRODUCT_EXCLUDED' }
    } else if (!sellers.has(comparableValue(mappedValue(row, 'seller_id', mapping)))) {
      reason = { sourceProductId, reason: 'SELLER_NOT_SELECTED' }
    } else if (!saleStatuses.has(comparableValue(mappedValue(row, 'sale_status', mapping)))) {
      reason = { sourceProductId, reason: 'SALE_STATUS_NOT_SELECTED' }
    } else if (makes.size && !makes.has(comparableValue(mappedValue(row, 'make', mapping)))) {
      reason = { sourceProductId, reason: 'MAKE_NOT_SELECTED' }
    } else if (!listingTypes.has(comparableValue(mappedValue(row, 'listing_type', mapping)))) {
      reason = { sourceProductId, reason: 'LISTING_TYPE_NOT_SELECTED' }
    } else {
      const missing = selection.required_fields.find((field) => {
        const selected = mappedValue(row, field, mapping)
        return selected === undefined || selected === null || (typeof selected === 'string' && !selected.trim())
      })
      if (missing) reason = { sourceProductId, reason: 'REQUIRED_FIELD_MISSING', field: missing }
    }
    if (reason) excluded.push(reason)
    else included.push(row)
  }
  return { included, excluded }
}

export function selectSupabaseCatalogRowsForSource(
  source: CatalogSourceRow,
  rows: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return selectSupabaseCatalogRowsWithDiagnostics(source, rows).included
}

export function selectSupabaseCatalogRowsWithDiagnostics(
  source: CatalogSourceRow,
  rows: Array<Record<string, unknown>>
): { included: Array<Record<string, unknown>>, warning: string | null } {
  const configuredSelection = source.connection_config?.selection
  if (!configuredSelection) {
    throw new CatalogFeedError('Supabase catalog selection is not configured', 409)
  }
  const result = applySupabaseCatalogSelection(
    rows,
    normalizeSupabaseCatalogSelection(configuredSelection),
    source.field_mapping ?? {}
  )
  const incomplete = result.excluded.filter(
    (item): item is SupabaseCatalogExcludedRow & { field: SupabaseCatalogRequiredField } =>
      item.reason === 'REQUIRED_FIELD_MISSING' && Boolean(item.field)
  )
  let warning: string | null = null
  if (incomplete.length) {
    const counts = new Map<SupabaseCatalogRequiredField, number>()
    for (const item of incomplete) counts.set(item.field, (counts.get(item.field) ?? 0) + 1)
    const summary = [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([field, count]) => `${field} (${count})`)
      .join(', ')
    warning = `Excluded products with incomplete required fields: ${summary}`
    if (!result.included.length) {
      throw new CatalogFeedError(
        `Supabase selection matched products but required fields are incomplete: ${summary}`,
        409
      )
    }
  }
  return { included: result.included, warning }
}

export function catalogSelectionCanRetireAll(
  sourceType: string,
  rawCount: number,
  eligibleCount: number
): boolean {
  return sourceType === 'supabase' && rawCount > 0 && eligibleCount === 0
}

function textValue(value: unknown, max = 2048): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const result = String(value).trim()
  return result ? result.slice(0, max) : null
}

function webUrl(value: unknown): string | null {
  const text = textValue(value)
  if (!text) return null
  try {
    const url = new URL(text)
    if (!['https:', 'http:'].includes(url.protocol)) return null
    url.hash = ''
    return url.toString().slice(0, 2048)
  } catch {
    return null
  }
}

function availability(value: unknown): NormalizedCatalogItem['availability'] {
  const status = String(value ?? '').trim().toLowerCase()
  if (['available', 'in_stock', 'instock', 'active', 'for sale', 'for_sale', 'forsale'].includes(status)) return 'available'
  if (['reserved', 'pending', 'on_hold', 'onhold'].includes(status)) return 'reserved'
  if (['sold', 'unavailable'].includes(status)) return 'sold'
  if (['removed', 'deleted', 'inactive', 'archived'].includes(status)) return 'removed'
  return 'unknown'
}

function attributes(
  item: Record<string, unknown>,
  mapping: CatalogFieldMapping
): Record<string, string | number | boolean | null> {
  const output: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(item).slice(0, 64)) {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      output[key.slice(0, 128)] = value as number | boolean | null
    } else if (typeof value === 'string') {
      output[key.slice(0, 128)] = value.slice(0, 1024)
    }
  }
  for (const field of [
    'merchant_offer_id', 'seller_id', 'sale_status', 'listing_type',
    'make', 'model', 'color', 'build_year', 'odometer_reading',
    'odometer_unit', 'body_style', 'series', 'badge', 'description'
  ] as const) {
    const mapped = mappedValue(item, field, mapping)
    if (typeof mapped === 'number' && Number.isFinite(mapped)) output[field] = mapped
    else {
      const value = textValue(mapped, 1024)
      if (value) output[field] = value
    }
  }
  return output
}

export function normalizeCatalogItems(
  rows: Array<Record<string, unknown>>,
  mapping: CatalogFieldMapping = {},
  governanceValue?: unknown
): NormalizedCatalogItem[] {
  const governance = normalizeCatalogFeedGovernance(governanceValue)
  const deduped = new Map<string, NormalizedCatalogItem>()
  for (const rawItem of rows.slice(0, MAX_ITEMS)) {
    const item = rowWithGovernedValues(rawItem, governance, mapping)
    const sourceId = textValue(mappedValue(item, 'source_product_id', mapping), 512)
    if (!sourceId) continue
    const vin = textValue(mappedValue(item, 'vin', mapping), 64)
    const make = textValue(item.make, 128)
    const model = textValue(item.model, 128)
    const year = textValue(item.year, 8)
    const name = textValue(mappedValue(item, 'name', mapping), 512)
      || [year, make, model].filter(Boolean).join(' ')
      || sourceId
    const rawPrice = textValue(mappedValue(item, 'price', mapping), 64)
    const parsedPrice = rawPrice ? Number(rawPrice.replace(/[^0-9.-]/g, '')) : NaN
    const currency = textValue(mappedValue(item, 'currency', mapping), 3)?.toUpperCase() ?? null
    const updated = textValue(mappedValue(item, 'source_updated_at', mapping), 64)
    const sourceUpdatedAt = updated && Number.isFinite(Date.parse(updated))
      ? new Date(updated).toISOString()
      : null

    deduped.set(sourceId, {
      source_product_id: sourceId,
      sku: textValue(mappedValue(item, 'sku', mapping), 256),
      stock_id: textValue(mappedValue(item, 'stock_id', mapping), 256),
      vin,
      name,
      product_type: textValue(mappedValue(item, 'product_type', mapping), 128)
        || (vin || make || model ? 'vehicle' : 'generic'),
      availability: availability(mappedValue(item, 'availability', mapping)),
      price: Number.isFinite(parsedPrice) ? parsedPrice : null,
      currency: currency?.length === 3 ? currency : null,
      product_url: webUrl(mappedValue(item, 'product_url', mapping)),
      primary_image_url: webUrl(mappedValue(item, 'primary_image_url', mapping)),
      attributes: attributes(item, mapping),
      source_updated_at: sourceUpdatedAt
    })
  }
  return [...deduped.values()]
}

async function readLimitedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > MAX_FEED_BYTES) throw new CatalogFeedError('Feed exceeds the 8 MiB limit', 413)
  if (!response.body) return ''

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_FEED_BYTES) {
      await reader.cancel()
      throw new CatalogFeedError('Feed exceeds the 8 MiB limit', 413)
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(body)
}

async function fetchFeed(urlValue: string, fetcher: typeof globalThis.fetch): Promise<string> {
  let current = validateCatalogFeedUrl(urlValue)
  for (let redirect = 0; redirect <= 3; redirect++) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20_000)
    try {
      const response = await fetcher(current, {
        redirect: 'manual',
        headers: { accept: 'application/json,text/csv,text/plain;q=0.8' },
        signal: controller.signal
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location || redirect === 3) throw new CatalogFeedError('Feed redirect limit exceeded', 502)
        current = validateCatalogFeedUrl(new URL(location, current).toString())
        continue
      }
      if (!response.ok) throw new CatalogFeedError(`Feed request failed with HTTP ${response.status}`, 502)
      return await readLimitedBody(response)
    } catch (error) {
      if (error instanceof CatalogFeedError) throw error
      throw new CatalogFeedError('Feed request failed', 502)
    } finally {
      clearTimeout(timeout)
    }
  }
  throw new CatalogFeedError('Feed redirect limit exceeded', 502)
}

async function fetchSupabaseRows(
  source: CatalogSourceRow,
  fetcher: typeof globalThis.fetch,
  requireComplete: boolean
): Promise<Array<Record<string, unknown>>> {
  if (!source.feed_url || !source.secret_encrypted || !source.secret_iv) {
    throw new CatalogFeedError('Supabase connection credentials are incomplete', 409)
  }
  const schema = textValue(source.connection_config?.schema, 64) || 'public'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
    throw new CatalogFeedError('Supabase schema is invalid')
  }
  const apiKey = await decryptToken(source.secret_encrypted, source.secret_iv)
  const rows: Array<Record<string, unknown>> = []
  const pageSize = 1000
  let expectedTotal: number | null = null

  for (let offset = 0; offset < MAX_ITEMS;) {
    const url = buildSupabaseCatalogPageUrl(source, offset, pageSize)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20_000)
    try {
      const response = await fetcher(url, {
        headers: {
          'accept': 'application/json',
          'apikey': apiKey,
          'authorization': `Bearer ${apiKey}`,
          'accept-profile': schema,
          ...(requireComplete ? { prefer: 'count=exact' } : {})
        },
        signal: controller.signal
      })
      if (!response.ok) throw new CatalogFeedError(`Supabase request failed with HTTP ${response.status}`, 502)
      const page = parseCatalogFeed(await readLimitedBody(response), 'json')
      if (requireComplete) {
        const range = /^(?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
        const total = range ? Number(range[3]) : NaN
        expectedTotal ??= total
        if (!range || !Number.isSafeInteger(total) || total > MAX_ITEMS || total !== expectedTotal
          || (page.length
            ? Number(range[1]) !== offset || Number(range[2]) !== offset + page.length - 1
            : offset < total) || offset + page.length > total) {
          throw new CatalogFeedError('Supabase returned an incomplete inventory snapshot', 502)
        }
      }
      rows.push(...page)
      if (requireComplete ? rows.length === expectedTotal : page.length < pageSize) break
      offset += page.length
    } finally {
      clearTimeout(timeout)
    }
  }
  return rows.slice(0, MAX_ITEMS)
}

export function keepUnambiguousProductIdentifiers<T extends {
  product_id: string
  identifier_type: ProductIdentifierType
  normalized_value: string
}>(identifiers: T[]): T[] {
  const byIdentity = new Map<string, T | null>()
  for (const identifier of identifiers) {
    const key = `${identifier.identifier_type}:${identifier.normalized_value}`
    const existing = byIdentity.get(key)
    if (existing === undefined) byIdentity.set(key, identifier)
    else if (existing && existing.product_id !== identifier.product_id) byIdentity.set(key, null)
  }
  return [...byIdentity.values()].filter((identifier): identifier is T => Boolean(identifier))
}

async function loadSourceRows(
  source: CatalogSourceRow,
  deps: CatalogSyncDeps,
  requireComplete: boolean
): Promise<{ rows: Array<Record<string, unknown>>, rawCount: number, warning: string | null, preserveMissing?: boolean }> {
  if (source.source_type === 'dealer_feed') {
    if (!deps.loadRows) throw new CatalogFeedError('Dealer Feed loader is unavailable', 503)
    const { rows, hasPaginationOverlap } = await deps.loadRows(source)
    return {
      rows,
      rawCount: rows.length,
      // An offset shift can repeat a vehicle and hide another. Only upsert what we observed.
      preserveMissing: hasPaginationOverlap,
      warning: hasPaginationOverlap ? 'Dealer Feed returned overlapping pages; removals were skipped' : null
    }
  }
  if (source.source_type === 'supabase') {
    const rawRows = await fetchSupabaseRows(source, deps.fetch, requireComplete)
    const selected = selectSupabaseCatalogRowsWithDiagnostics(source, rawRows)
    return { rows: selected.included, rawCount: rawRows.length, warning: selected.warning }
  }
  if (!source.feed_url) throw new CatalogFeedError('Catalog source has no feed URL')
  const rows = parseCatalogFeed(
    await fetchFeed(source.feed_url, deps.fetch),
    source.feed_format,
    source.item_path
  )
  return { rows, rawCount: rows.length, warning: null }
}

async function beginSync(deps: CatalogSyncDeps, source: CatalogSourceRow, daily: boolean): Promise<string | null> {
  return deps.transaction(async (db) => {
    const locked = await db.query(
      `SELECT 1 FROM crm_catalog_sources WHERE client_id = $1 AND id = $2
        AND status IN ('active', 'error') FOR UPDATE`,
      [source.client_id, source.id]
    )
    if (!locked.rows?.length) {
      if (daily) return null
      throw new CatalogFeedError('Catalog source is not active', 409)
    }
    if (daily) {
      const attempt = await db.query(
        `SELECT 1 FROM crm_catalog_sources source WHERE client_id = $1 AND id = $2
          AND (${catalogSyncAttemptedTodaySql} OR EXISTS (
            SELECT 1 FROM crm_catalog_sync_runs run WHERE run.catalog_source_id = source.id
              AND run.status = 'running' AND run.started_at >= NOW() - INTERVAL '15 minutes'
          ))`,
        [source.client_id, source.id]
      )
      if (attempt.rows?.length) return null
    }
    await db.query(
      `UPDATE crm_catalog_sync_runs
          SET status = 'failed',
              error_message = 'Sync lease expired',
              completed_at = NOW()
        WHERE catalog_source_id = $1
          AND status = 'running'
          AND started_at < NOW() - INTERVAL '15 minutes'`,
      [source.id]
    )
    try {
      const result = await db.query(
        `INSERT INTO crm_catalog_sync_runs (client_id, catalog_source_id)
         VALUES ($1, $2)
         RETURNING id`,
        [source.client_id, source.id]
      )
      await db.query(
        `UPDATE crm_catalog_sources
            SET last_sync_status = 'running',
                last_sync_error = NULL,
                updated_at = NOW()
          WHERE client_id = $1 AND id = $2`,
        [source.client_id, source.id]
      )
      return result.rows?.[0]?.id as string
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === '23505') {
        throw new CatalogFeedError('A catalog sync is already running', 409)
      }
      throw error
    }
  })
}

async function failSync(
  deps: CatalogSyncDeps,
  source: CatalogSourceRow,
  runId: string,
  error: unknown
): Promise<void> {
  const message = (error instanceof Error ? error.message : 'Catalog sync failed').slice(0, 1000)
  await deps.transaction(async (db) => {
    await db.query('SELECT 1 FROM crm_catalog_sources WHERE client_id = $1 AND id = $2 FOR UPDATE',
      [source.client_id, source.id])
    const failed = await db.query(
      `UPDATE crm_catalog_sync_runs
          SET status = 'failed', error_message = $3, completed_at = NOW()
        WHERE client_id = $1 AND id = $2 AND status = 'running' RETURNING id`,
      [source.client_id, runId, message]
    )
    if (!failed.rows?.length) return
    await db.query(
      `UPDATE crm_catalog_sources
          SET status = 'error',
              last_sync_status = 'failed',
              last_sync_error = $3,
              updated_at = NOW()
        WHERE client_id = $1 AND id = $2 AND status IN ('active', 'error')
          AND updated_at = (SELECT started_at FROM crm_catalog_sync_runs WHERE client_id = $1 AND id = $4)`,
      [source.client_id, source.id, message, runId]
    )
  })
}

export function syncCatalogSource(clientId: string, sourceId: string, overrides?: Partial<CatalogSyncDeps>): Promise<CatalogSyncResult>
export function syncCatalogSource(clientId: string, sourceId: string, overrides: Partial<CatalogSyncDeps>,
  schedule: { daily: true }): Promise<CatalogSyncResult | null>
export async function syncCatalogSource(
  clientId: string,
  sourceId: string,
  overrides: Partial<CatalogSyncDeps> = {},
  schedule?: { daily: true }
): Promise<CatalogSyncResult | null> {
  const deps = { ...DEFAULT_DEPS, ...overrides }
  const source = await deps.queryOne<CatalogSourceRow>(
    `SELECT source.id,
            source.client_id,
            source.source_type,
            source.status,
            source.feed_url,
            source.feed_format,
            source.item_path,
            source.field_mapping,
            source.connection_config,
            credential.secret_encrypted,
            credential.secret_iv
       FROM crm_catalog_sources source
       LEFT JOIN crm_catalog_source_credentials credential
         ON credential.client_id = source.client_id
        AND credential.catalog_source_id = source.id
      WHERE source.client_id = $1 AND source.id = $2`,
    [clientId, sourceId]
  )
  if (!source) throw new CatalogFeedError('Catalog source not found', 404)
  if (source.status === 'paused' || source.status === 'disconnected') {
    if (schedule?.daily) return null
    throw new CatalogFeedError('Catalog source is not active', 409)
  }

  const runId = await beginSync(deps, source, Boolean(schedule?.daily))
  if (!runId) return null
  try {
    const loaded = await loadSourceRows(source, deps, Boolean(schedule?.daily))
    const rows = loaded.rows
    const items = normalizeCatalogItems(
      rows,
      source.field_mapping ?? {},
      source.source_type === 'feed' ? source.connection_config?.governance : undefined
    )
    if ((schedule?.daily || source.source_type === 'dealer_feed') && items.length !== rows.length) {
      throw new CatalogFeedError('Inventory contains unidentifiable, duplicate or excess products')
    }
    if (!items.length && !catalogSelectionCanRetireAll(source.source_type, loaded.rawCount, 0)) {
      throw new CatalogFeedError('Feed contained no valid products; existing inventory was preserved')
    }

    const result = await deps.transaction(async (db) => {
      const lease = await db.query(
        `SELECT 1 FROM crm_catalog_sources source
          WHERE source.client_id = $1 AND source.id = $2 AND source.status IN ('active', 'error')
            AND EXISTS (SELECT 1 FROM crm_catalog_sync_runs run
              WHERE run.client_id = source.client_id AND run.catalog_source_id = source.id
                AND run.id = $3 AND run.status = 'running' AND source.updated_at = run.started_at)
          FOR UPDATE OF source`,
        [clientId, sourceId, runId]
      )
      if (!lease.rows?.length) throw new CatalogFeedError('Catalog sync is no longer active', 409)
      const upserted = await db.query(
        `WITH incoming AS (
           SELECT *
             FROM jsonb_to_recordset($3::jsonb) AS item(
               source_product_id TEXT,
               sku TEXT,
               stock_id TEXT,
               name TEXT,
               product_type TEXT,
               availability TEXT,
               price NUMERIC,
               currency TEXT,
               product_url TEXT,
               primary_image_url TEXT,
               attributes JSONB,
               source_updated_at TIMESTAMPTZ
             )
         )
         INSERT INTO crm_products (
           client_id, catalog_source_id, source_product_id, sku, stock_id, name,
           product_type, availability, price, currency, product_url, primary_image_url,
           attributes, source_updated_at, deleted_at, updated_at
         )
         SELECT $1, $2, source_product_id, sku, stock_id, name, product_type,
                availability, price, currency, product_url, primary_image_url,
                attributes, source_updated_at, NULL, NOW()
           FROM incoming
         ON CONFLICT (client_id, catalog_source_id, source_product_id)
         DO UPDATE SET
           sku = EXCLUDED.sku,
           stock_id = EXCLUDED.stock_id,
           name = EXCLUDED.name,
           product_type = EXCLUDED.product_type,
           availability = EXCLUDED.availability,
           price = EXCLUDED.price,
           currency = EXCLUDED.currency,
           product_url = EXCLUDED.product_url,
           primary_image_url = EXCLUDED.primary_image_url,
           attributes = EXCLUDED.attributes,
           source_updated_at = EXCLUDED.source_updated_at,
           deleted_at = NULL,
           updated_at = CASE
             WHEN EXCLUDED.availability IN ('sold', 'removed')
               AND crm_products.availability IN ('sold', 'removed') AND crm_products.deleted_at IS NULL
             THEN crm_products.updated_at ELSE NOW() END
         RETURNING id, source_product_id`,
        [clientId, sourceId, JSON.stringify(items)]
      )
      const productBySourceId = new Map(
        (upserted.rows ?? []).map(row => [row.source_product_id as string, row.id as string])
      )
      const productIds = [...productBySourceId.values()]
      await db.query(
        `DELETE FROM crm_product_identifiers
          WHERE client_id = $1
            AND catalog_source_id = $2
            AND product_id = ANY($3::uuid[])`,
        [clientId, sourceId, productIds]
      )

      const identifiers: Array<{
        product_id: string
        identifier_type: ProductIdentifierType
        normalized_value: string
      }> = []
      for (const item of items) {
        const productId = productBySourceId.get(item.source_product_id)
        if (!productId) continue
        for (const [type, value] of [
          ['vin', item.vin],
          ['stock_id', item.stock_id],
          ['sku', item.sku],
          ['source_product_id', item.source_product_id],
          ['product_url', item.product_url]
        ] as Array<[ProductIdentifierType, string | null]>) {
          if (!value) continue
          identifiers.push({
            product_id: productId,
            identifier_type: type,
            normalized_value: normalizeProductIdentifier(type, value)
          })
        }
      }
      const unambiguousIdentifiers = keepUnambiguousProductIdentifiers(identifiers)
      if (unambiguousIdentifiers.length) {
        await db.query(
          `INSERT INTO crm_product_identifiers (
             client_id, catalog_source_id, product_id, identifier_type, normalized_value
           )
           SELECT $1, $2, identifier.product_id, identifier.identifier_type, identifier.normalized_value
             FROM jsonb_to_recordset($3::jsonb) AS identifier(
               product_id UUID,
               identifier_type TEXT,
               normalized_value TEXT
             )
           ON CONFLICT (client_id, catalog_source_id, identifier_type, normalized_value)
           DO UPDATE SET product_id = EXCLUDED.product_id`,
          [clientId, sourceId, JSON.stringify(unambiguousIdentifiers)]
        )
      }

      const removed = loaded.preserveMissing
        ? null
        : await db.query(
            `UPDATE crm_products
            SET availability = 'removed',
                deleted_at = CASE WHEN availability IN ('sold', 'removed') THEN updated_at ELSE NOW() END,
                updated_at = NOW()
          WHERE client_id = $1
            AND catalog_source_id = $2
            AND source_product_id <> ALL($3::text[])
            AND deleted_at IS NULL
          RETURNING id`,
            [clientId, sourceId, items.map(item => item.source_product_id)]
          )
      await db.query(
        `UPDATE crm_catalog_sync_runs
            SET status = 'succeeded',
                fetched_count = $3,
                upserted_count = $4,
                removed_count = $5,
                error_message = $6,
                completed_at = NOW()
          WHERE client_id = $1 AND id = $2`,
        [clientId, runId, loaded.rawCount, productBySourceId.size, removed?.rows?.length ?? 0, loaded.warning]
      )
      await db.query(
        `UPDATE crm_catalog_sources
            SET status = 'active',
                last_synced_at = NOW(),
                last_sync_status = 'succeeded',
                last_sync_error = $4,
                last_item_count = $3,
                updated_at = NOW()
          WHERE client_id = $1 AND id = $2`,
        [clientId, sourceId, productBySourceId.size, loaded.warning]
      )
      return {
        upserted: productBySourceId.size,
        removed: removed?.rows?.length ?? 0
      }
    })
    return { runId, fetched: loaded.rawCount, ...result }
  } catch (error) {
    await failSync(deps, source, runId, error)
    throw error
  }
}
