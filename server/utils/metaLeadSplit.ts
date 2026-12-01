export interface MetaLeadSplit {
  onsite: number
  website: number
}

export function verifiedMetaLeadSplit(actions?: Array<{ action_type: string, value?: string }>): MetaLeadSplit | null {
  if (!actions?.length) return null
  const count = (type: string) => {
    const entries = actions.filter(action => action.action_type === type)
    if (!entries.length) return 0
    const raw = entries[0]?.value?.trim()
    const value = raw ? Number(raw) : NaN
    return entries.length === 1 && Number.isFinite(value) && value >= 0 ? value : NaN
  }
  const onsite = count('onsite_conversion.lead_grouped')
  const website = count('offsite_conversion.fb_pixel_lead')
  const aggregate = count('lead')
  return Math.abs(onsite + website - aggregate) <= 0.000001 ? { onsite, website } : null
}
