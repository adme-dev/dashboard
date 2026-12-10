export type McpPrincipalType = 'staff' | 'client_user'

/** Only omitted values are legacy staff credentials. */
export function parseMcpPrincipalType(value: unknown): McpPrincipalType | null {
  if (value === undefined) return 'staff'
  return value === 'staff' || value === 'client_user' ? value : null
}
