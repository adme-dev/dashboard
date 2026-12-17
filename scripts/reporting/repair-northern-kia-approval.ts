import { createHash, createPublicKey, verify } from 'node:crypto'

export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const digest = (value: unknown) => hash(JSON.stringify(value))
const maxAgeMs = 30 * 60_000

// A separate protected code review must install the independent custodian's SPKI fingerprint.
// An operator-supplied PEM or environment setting cannot configure the production pin.
export const productionApprovalFingerprint: string | null = null

type Approval = { action: 'apply' | 'rollback', scope: string, receipt: string | null, key: string }

export function approvalAuthority(pem: string, pinnedFingerprint: string | null) {
  if (!pem.trim().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Approval authority must supply a public PEM')
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Approval key must be an Ed25519 public key')
  const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
  if (!pinnedFingerprint) throw new Error('The independent production approval key is not pinned')
  if (fingerprint !== pinnedFingerprint) throw new Error('Approval public key does not match the independent pin')
  return { key, fingerprint }
}

export function createApprovalRequest(approval: Approval) {
  return Buffer.from(JSON.stringify({ version: 1, ...approval, issuedAt: Date.now() })).toString('base64url')
}

export function verifyApproval(
  request: string, signature: string, authority: ReturnType<typeof approvalAuthority>, expected: Approval
) {
  if (!/^[\w-]{1,700}$/.test(request) || !/^[\w-]{86}$/.test(signature)
    || !verify(null, Buffer.from(request, 'ascii'), authority.key, Buffer.from(signature, 'base64url')))
    throw new Error('Operator approval signature is invalid')

  let record: Approval & { version: number, issuedAt: number }
  try {
    record = JSON.parse(Buffer.from(request, 'base64url').toString('utf8'))
  } catch {
    throw new Error('Operator approval request is invalid')
  }
  if (!record || record.version !== 1 || record.action !== expected.action || record.scope !== expected.scope
    || record.receipt !== expected.receipt || record.key !== expected.key
    || !Number.isSafeInteger(record.issuedAt) || record.issuedAt > Date.now())
    throw new Error('Approved baseline, target or receipt changed')
  return { digest: digest([request, signature]), issuedAt: record.issuedAt, fresh: Date.now() - record.issuedAt <= maxAgeMs }
}
