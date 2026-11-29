import { afterEach, expect, it, vi } from 'vitest'
import { setCachedCfBindings } from '../../../server/utils/cfBindings'
import { decryptToken, encryptToken } from '../../../server/utils/tokenCrypto'

const keyName = 'REPO_TOKEN_ENCRYPTION_KEY'
const localKey = Buffer.alloc(32, 1).toString('base64')
const pagesKey = Buffer.alloc(32, 2).toString('base64')

afterEach(() => {
  setCachedCfBindings({})
  vi.unstubAllEnvs()
})

it('uses the Pages binding in preference to local configuration and respects binding changes', async () => {
  vi.stubEnv(keyName, localKey)
  const local = await encryptToken('local fixture')
  setCachedCfBindings({ [keyName]: pagesKey })
  await expect(decryptToken(local.ciphertext, local.iv)).rejects.toThrow()
  const pages = await encryptToken('Pages fixture')
  await expect(decryptToken(pages.ciphertext, pages.iv)).resolves.toBe('Pages fixture')
  setCachedCfBindings({})
  await expect(decryptToken(local.ciphertext, local.iv)).resolves.toBe('local fixture')
  vi.stubEnv(keyName, '')
  await expect(encryptToken('missing binding')).rejects.toThrow('not configured')
})
