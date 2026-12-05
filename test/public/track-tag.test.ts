// @vitest-environment happy-dom
/**
 * Loads the real public/track.js IIFE in a DOM harness and asserts the rewired
 * transport: it posts the Slice-1 batch shape to OUR origin with the write key
 * on the query string. Complements the live browser proof in the plan's Task 10.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseTrackPayload } from '../../server/utils/tracking/track-schema'

const TAG_SRC = readFileSync(resolve(__dirname, '../../public/track.js'), 'utf8')

function loadTag() {
  ;(window as any).xf?.destroy?.()
  // Fresh eval each time so module-level state (WRITE_KEY) resets.
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'navigator', TAG_SRC)(window, document, navigator)
}

const NATIVE_PUSH_STATE = window.history.pushState

describe('public/track.js transport', () => {
  let beacons: { url: string, body: string }[]
  let requests: { url: string, body: string }[]
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    ;(window as any).xf?.destroy?.()
    window.history.pushState = NATIVE_PUSH_STATE
    document.head.innerHTML = ''
    document.body.innerHTML = ''
    window.history.replaceState({}, '', '/')
    beacons = []
    requests = []
    // happy-dom may not implement sendBeacon — define a capturing stub.
    ;(navigator as any).sendBeacon = vi.fn((url: string, blob: any) => {
      // Blob.text() is async; read the stored parts synchronously via our own shape.
      beacons.push({ url, body: blob?._body ?? '' })
      return true
    })
    // Capture Blob contents synchronously for assertion.
    const RealBlob = globalThis.Blob
    ;(globalThis as any).Blob = class extends RealBlob {
      _body: string
      constructor(parts: any[], opts: any) {
        super(parts, opts)
        this._body = String(parts?.[0] ?? '')
      }
    }
    fetchSpy = vi.fn((url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        requests.push({ url: String(url), body: String(options.body ?? '') })
      }
      return Promise.resolve({ ok: true })
    })
    vi.stubGlobal('fetch', fetchSpy)
    document.cookie = '_xf_consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    // Expire any _ga cookie a prior test may have set — happy-dom's document
    // persists cookies across tests in this file, and this cookie isn't
    // otherwise cleared between runs.
    document.cookie = '_ga=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    document.cookie = '_fbp=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    document.cookie = '_fbc=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    localStorage.clear()
    sessionStorage.clear()
  })

  it('records campaign-attributed provider iframe interactions without treating them as leads', async () => {
    window.history.pushState({}, '', '/service?utm_source=meta&utm_medium=paid_social&utm_campaign=service-july')
    // A focusable frame-shaped element avoids happy-dom making a real network
    // request when an iframe with an external src is attached.
    const xtime = document.createElement('button') as any
    Object.defineProperty(xtime, 'tagName', { value: 'IFRAME' })
    Object.defineProperty(xtime, 'src', {
      value: 'https://consumer.xtime.net.au/xt/scheduling/?webKey=dealer-key'
    })
    document.body.appendChild(xtime)
    const podium = document.createElement('iframe')
    podium.id = 'podium-bubble'
    podium.dataset.cy = 'podium-website-widget-iframe'
    document.body.appendChild(podium)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    xtime.focus()
    window.dispatchEvent(new Event('blur'))
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    const xtimeEvent = JSON.parse(requests[0].body).events[0]
    expect(xtimeEvent.event_name).toBe('provider_interaction')
    expect(xtimeEvent.event_data).toEqual(expect.objectContaining({
      provider: 'xtime',
      interaction_type: 'iframe_focus',
      attribution_confidence: 'interaction_observed',
      provider_host: 'consumer.xtime.net.au'
    }))
    expect(xtimeEvent.attribution).toEqual(expect.objectContaining({
      utm_source: 'meta',
      utm_campaign: 'service-july'
    }))

    podium.focus()
    window.dispatchEvent(new Event('blur'))
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    window.dispatchEvent(new Event('blur'))
    await new Promise(resolve => setTimeout(resolve, 1))

    expect(requests).toHaveLength(2)
    const podiumEvent = JSON.parse(requests[1].body).events[0]
    expect(podiumEvent.event_name).toBe('provider_interaction')
    expect(podiumEvent.event_data).toEqual(expect.objectContaining({
      provider: 'podium',
      interaction_type: 'iframe_focus',
      attribution_confidence: 'interaction_observed',
      provider_host: 'connect.podium.com'
    }))
  })

  it('exposes window.xf (not engagrTrack)', () => {
    loadTag()
    expect((window as any).xf).toBeTruthy()
    expect(typeof (window as any).xf.track).toBe('function')
    expect((window as any).engagrTrack).toBeUndefined()
  })

  it.each(['/admin', '/customer/garage', '/builder/home', '/sign-in', '/widgets/embed'])(
    'does not collect events or form identity after SPA navigation to %s', (path) => {
      loadTag()
      ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
      requests = []
      window.history.pushState({}, '', path)
      ;(window as any).xf.track('page_view')
      expect((window as any).xf.captureLeadContext({ formId: 'private-form' })).toBeNull()
      const form = document.createElement('form')
      form.setAttribute('data-zeroflow-lead', 'true')
      form.innerHTML = '<input type="email" name="email" value="private@example.test">'
      document.body.appendChild(form)
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      expect(requests).toHaveLength(0)
    }
  )

  it('resumes public SPA tracking without leaking the previous private URL', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    window.history.pushState({}, '', '/customer/private-account')
    requests = []
    window.history.pushState({}, '', '/vehicles')
    expect(requests).toHaveLength(1)
    const event = JSON.parse(requests[0].body).events[0]
    expect(event.page_url).toContain('/vehicles')
    expect(event.referrer).toBeNull()
  })

  it('does not retain private form fields for an abandonment event on a later public page', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    window.history.pushState({}, '', '/customer/private-account')
    const form = document.createElement('form')
    form.id = 'private-account-form'
    form.innerHTML = '<input name="private_account_field">'
    document.body.appendChild(form)
    const input = form.querySelector('input')!
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    form.remove()
    window.history.pushState({}, '', '/vehicles')
    requests = []
    window.dispatchEvent(new Event('beforeunload'))
    const payloads = requests.map(request => JSON.parse(request.body))
    expect(JSON.stringify(payloads)).not.toContain('private_account')
  })

  it('rejects a private page URL supplied as an event override', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []
    ;(window as any).xf.track('page_view', {}, { pageUrl: 'https://dealer.test/customer/account' })
    expect(requests).toHaveLength(0)
  })

  it('drops events when no write key is set', () => {
    loadTag()
    ;(window as any).xf.init({}) // no writeKey
    ;(window as any).xf.track('page_view', { a: 1 })
    expect(beacons.length).toBe(0)
  })

  it('waits for manual init when GTM strips the script write key', () => {
    const script = document.createElement('script')
    document.head.appendChild(script)
    Object.defineProperty(script, 'src', { value: 'https://app.xeroflow.io/track.js' })
    const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script)
    const addListener = vi.spyOn(window, 'addEventListener')

    loadTag()

    expect(addListener.mock.calls.filter(([name]) => name === 'blur')).toHaveLength(0)
    expect(requests).toHaveLength(0)

    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })

    expect(addListener.mock.calls.filter(([name]) => name === 'blur')).toHaveLength(1)
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toContain('/api/public/track?k=TESTKEY')

    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })

    expect(addListener.mock.calls.filter(([name]) => name === 'blur')).toHaveLength(1)
    expect(requests).toHaveLength(1)

    currentScript.mockRestore()
    addListener.mockRestore()
  })

  it('posts to the tracker origin when GTM calls init from an inline bootstrap', () => {
    const trackerScript = document.createElement('script')
    Object.defineProperty(trackerScript, 'src', {
      value: 'https://app.xeroflow.io/track.js?v=gtm-cache-bust'
    })
    const querySelector = vi.spyOn(document, 'querySelector').mockImplementation((selector: string) => {
      return selector === 'script[src*="track.js"]' ? trackerScript : null
    })

    const inlineBootstrap = document.createElement('script')
    document.head.appendChild(inlineBootstrap)
    const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(inlineBootstrap)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://app.xeroflow.io/api/public/track?k=TESTKEY')

    currentScript.mockRestore()
    querySelector.mockRestore()
  })

  it('posts a schema-valid batch to /api/public/track?k=KEY with a generated event_id', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    // init() fires its own page_view; clear and emit a deterministic one.
    requests = []
    ;(window as any).xf.track('phone_click', { phone_number: '+61399999999' })

    expect(requests.length).toBe(1)
    const { url, body } = requests[0]
    expect(url).toContain('/api/public/track?k=TESTKEY')

    const parsed = parseTrackPayload(JSON.parse(body))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const ev = parsed.payload.events[0]
      expect(ev.event_name).toBe('phone_click')
      expect(ev.event_id).toBeTruthy()
      expect(ev.anon_id).toBeTruthy()
      expect(typeof ev.occurred_at).toBe('number')
    }
  })

  it('records tel link intent estate-wide, including clicks on nested link content', () => {
    const link = document.createElement('a')
    link.href = 'tel:+61395550000'
    link.innerHTML = '<span>Call Brighton Nissan</span>'
    link.addEventListener('click', event => event.preventDefault())
    document.body.appendChild(link)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    link.querySelector('span')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    const events = requests.flatMap(request => JSON.parse(request.body).events)
    const phoneClick = events.find(event => event.event_name === 'phone_click')
    expect(phoneClick).toEqual(expect.objectContaining({
      event_data: expect.objectContaining({
        phone_number: '+61395550000',
        link_text: 'Call Brighton Nissan'
      })
    }))
    expect(parseTrackPayload({ events: [phoneClick] }).ok).toBe(true)
  })

  it('prefers fetch delivery when sendBeacon is available', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    fetchSpy.mockClear()
    requests = []
    beacons = []

    ;(window as any).xf.track('page_view', { verification: 'fetch-first' })

    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/public/track?k=TESTKEY'),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(String),
        keepalive: true,
        mode: 'cors'
      })
    )
    expect(beacons).toHaveLength(0)
  })

  it('falls back to sendBeacon after a fetch network failure', async () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    await Promise.resolve()
    fetchSpy.mockRejectedValueOnce(new Error('network unavailable'))
    beacons = []

    ;(window as any).xf.track('page_view', { verification: 'beacon-fallback' })

    await vi.waitFor(() => expect(beacons).toHaveLength(1))
    expect(beacons[0].url).toContain('/api/public/track?k=TESTKEY')
  })

  it('reuses one conversion event ID for the server batch and GTM data layer', async () => {
    const script = document.createElement('script')
    script.setAttribute('data-auto', 'false')
    document.head.appendChild(script)
    Object.defineProperty(script, 'src', { value: 'https://dashboard.example/track.js' })
    const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script)
    const insertScript = vi.spyOn(document.head, 'insertBefore').mockImplementation(node => node)

    vi.stubGlobal('fetch', vi.fn((url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        requests.push({ url: String(url), body: String(options.body ?? '') })
        return Promise.resolve({ ok: true })
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          gtm: {
            enabled: true,
            containerId: 'GTM-TEST'
          }
        })
      })
    }))

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', gtmBridge: true })
    // dataLayer is truthy as soon as init() pushes the Consent Mode v2
    // 'default' signal, which happens synchronously and before the async GTM
    // config fetch resolves — wait for GTM's own bootstrap marker instead so
    // this doesn't race ahead of injectGtmScript() and leak a pending
    // insertBefore call into a later test.
    await vi.waitFor(() => {
      expect((window as any).dataLayer.some((entry: any) => entry && entry.event === 'gtm.js')).toBe(true)
    })

    requests = []
    ;(window as any).dataLayer = []
    ;(window as any).xf.track('lead', { form_id: 'test-lead-form' })

    expect(requests).toHaveLength(1)
    expect((window as any).dataLayer).toHaveLength(1)

    const serverEvent = JSON.parse(requests[0].body).events[0]
    const browserEvent = (window as any).dataLayer[0]
    expect(browserEvent.event).toBe('generate_lead')
    expect(browserEvent.event_id).toBe(serverEvent.event_id)

    currentScript.mockRestore()
    insertScript.mockRestore()
  })

  it('bridges a caller-owned conversion ID to an existing dataLayer without injecting GTM', () => {
    const insertScript = vi.spyOn(document.head, 'insertBefore').mockImplementation(node => node)
    ;(window as any).dataLayer = []

    loadTag()
    ;(window as any).xf.init({
      writeKey: 'TESTKEY',
      dataLayerBridge: true,
      forms: false
    })
    fetchSpy.mockClear()
    requests = []
    ;(window as any).dataLayer = []

    const eventId = (window as any).xf.createEventId()
    const returnedEventId = (window as any).xf.track(
      'generate_lead',
      { form_id: 'big-garage-enquiry' },
      { eventId }
    )

    expect(returnedEventId).toBe(eventId)
    expect(requests).toHaveLength(1)
    expect((window as any).dataLayer).toEqual([
      expect.objectContaining({
        event: 'generate_lead',
        event_id: eventId,
        form_id: 'big-garage-enquiry'
      })
    ])
    expect(JSON.parse(requests[0].body).events[0].event_id).toBe(eventId)
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(insertScript).not.toHaveBeenCalled()

    insertScript.mockRestore()
  })

  it('replaces an invalid caller event ID before transport', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    const eventId = (window as any).xf.track('generate_lead', {}, { eventId: '   ' })

    expect(eventId).toBeTruthy()
    expect(eventId).not.toBe('   ')
    expect(JSON.parse(requests[0].body).events[0].event_id).toBe(eventId)
  })

  it('forwards email click IDs from the landing URL attribution', () => {
    window.history.pushState({}, '', '/offers?utm_source=email&utm_medium=email&utm_campaign=camp-1&email_click_id=click-1')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []
    ;(window as any).xf.track('page_view', {})

    const parsed = parseTrackPayload(JSON.parse(requests[0].body))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.payload.events[0].attribution?.email_click_id).toBe('click-1')
    }
  })

  it('forwards the raw _xf_consent cookie value in the batch (cross-origin relay)', () => {
    const cookie = JSON.stringify({ tracking: true, analytics: true, marketing: false, updatedAt: '2026-05-31T00:00:00Z' })
    document.cookie = '_xf_consent=' + encodeURIComponent(cookie) + '; path=/'
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []
    ;(window as any).xf.track('phone_click', {})

    expect(requests.length).toBe(1)
    const payload = JSON.parse(requests[0].body)
    expect(payload.consent).toBe(cookie)
    // and the server schema accepts it
    expect(parseTrackPayload(payload).ok).toBe(true)
  })

  it('parses the real GA4 client_id out of the _ga cookie and includes it in the batch attribution', () => {
    document.cookie = '_ga=GA1.2.1234567890.1234567890; path=/'
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    ;(window as any).xf.track('page_view', {})

    const parsed = parseTrackPayload(JSON.parse(requests[0]!.body))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.payload.events[0]!.attribution?.ga_client_id).toBe('1234567890.1234567890')
    }
  })

  it('sends a null GA4 client_id when the _ga cookie is absent', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    ;(window as any).xf.track('page_view', {})

    const parsed = parseTrackPayload(JSON.parse(requests[0]!.body))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.payload.events[0]!.attribution?.ga_client_id ?? null).toBeNull()
    }
  })

  it('sends only submission identity and attribution to the reconciliation endpoint', () => {
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: true,
      analytics: true,
      marketing: true,
      updatedAt: '2026-07-24T00:00:00Z'
    })) + '; path=/'
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    const form = document.createElement('form')
    form.id = 'vehicle-enquiry'
    form.innerHTML = `
      <input type="email" name="email" value="person@example.com">
      <input type="tel" name="mobile" value="0400123456">
      <input type="hidden" name="stock_number" value="S1234">
      <textarea name="message">Private free-text message</textarea>
    `
    document.body.appendChild(form)
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    const intent = requests.find(request => request.url.includes('/api/public/lead-intent'))
    const tracking = requests.find(request => request.url.includes('/api/public/track'))
    expect(intent).toBeTruthy()
    expect(tracking).toBeTruthy()

    const payload = JSON.parse(intent!.body)
    expect(payload.identity).toEqual({
      email: 'person@example.com',
      phone: '0400123456'
    })
    expect(payload.vehicle_reference).toBe('S1234')
    expect(payload.browser_event_id).toBe(JSON.parse(tracking!.body).events[0].event_id)
    expect(intent!.body).not.toContain('Private free-text message')
    expect((form.querySelector('[name="zeroflow_browser_event_id"]') as HTMLInputElement).value)
      .toBe(payload.browser_event_id)
    expect((form.querySelector('[name="zeroflow_last_landing_page"]') as HTMLInputElement).value)
      .toContain(window.location.pathname)
  })

  it('creates a non-PII provider lead context and tracks one correlation candidate', () => {
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: true,
      analytics: true,
      marketing: true,
      updatedAt: '2026-07-28T00:00:00Z',
      noticeUrl: 'https://consent.example/policy?customer=person@example.com&token=url-secret',
      policyVersion: 'private-policy-version',
      decisionMethod: 'customer-specific-preference'
    })) + '; path=/'
    window.history.pushState(
      {},
      '',
      '/unsubscribe/url-person@example.com/url-secret?utm_source=google&gclid=EAIaIQobChMI3PHq4Yz2hAMVWxSDAx1LqgAqEAAYASAAEgLXePD_BwE&fbclid=person@example.com&email_click_id=reset-token&campaign_id=person@example.com&email=url-person@example.com&reset_token=url-secret&utm_content=url-person@example.com&utm_term=url-secret'
    )
    document.body.innerHTML = `
      <form>
        <input type="email" value="person@example.com">
        <input type="tel" value="0400123456">
        <textarea>Private free-text message</textarea>
      </form>
    `
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', forms: false })
    requests = []

    const context = (window as any).xf.captureLeadContext({
      eventId: '11111111-1111-4111-8111-111111111111',
      formId: 'dealer-studio-enquiry',
      formName: 'person@example.com',
      vehicleReference: '0400123456'
    })

    expect(context.browserEventId).toBe('11111111-1111-4111-8111-111111111111')
    expect(context.fields.zeroflow_browser_event_id).toBe('11111111-1111-4111-8111-111111111111')
    expect(context.fields.zeroflow_first_utm_source).toBeUndefined()
    expect(context.fields.zeroflow_last_gclid).toBe('EAIaIQobChMI3PHq4Yz2hAMVWxSDAx1LqgAqEAAYASAAEgLXePD_BwE')
    expect(context.fields.zeroflow_last_fbclid).toBeUndefined()
    expect(context.fields.zeroflow_last_email_click_id).toBeUndefined()
    expect(context.fields.zeroflow_last_campaign_id).toBeUndefined()
    expect(context.fields.zeroflow_landing_page).toBeUndefined()
    expect(context.fields.zeroflow_last_utm_content).toBeUndefined()
    expect(context.fields.zeroflow_last_utm_term).toBeUndefined()
    expect(JSON.stringify(context)).not.toMatch(/person@example\.com|0400123456|Private free-text message|url-secret|reset-token/)
    expect(requests).toHaveLength(1)

    const bridgePayload = JSON.parse(requests[0].body)
    const event = bridgePayload.events[0]
    expect(event.event_name).toBe('form_submit')
    expect(event.event_id).toBe('11111111-1111-4111-8111-111111111111')
    expect(event.page_url).toBe('http://localhost:3000/')
    expect(event.referrer).toBeNull()
    expect(event.attribution).toEqual(expect.objectContaining({
      gclid: 'EAIaIQobChMI3PHq4Yz2hAMVWxSDAx1LqgAqEAAYASAAEgLXePD_BwE',
      fbc: null,
      fbp: null
    }))
    expect(event.attribution).not.toHaveProperty('utm_content')
    expect(event.attribution).not.toHaveProperty('utm_term')
    expect(event.attribution).not.toHaveProperty('utm_source')
    expect(event.attribution).not.toHaveProperty('fbclid')
    expect(event.attribution).not.toHaveProperty('email_click_id')
    expect(event.attribution).not.toHaveProperty('campaign_id')
    expect(JSON.stringify(event)).not.toMatch(/person@example\.com|0400123456|Private free-text message|url-secret|reset-token/)
    expect(event.event_data).toEqual(expect.objectContaining({
      lead_eligible: true,
      capture_source: 'explicit_provider_bridge'
    }))
    expect(event.event_data).not.toHaveProperty('form_id')
    expect(event.event_data).not.toHaveProperty('form_name')
    expect(event.event_data).not.toHaveProperty('vehicle_reference')
    expect(bridgePayload.consent).not.toContain('person@example.com')
    expect(bridgePayload.consent).not.toContain('url-secret')
    expect(bridgePayload.consent).not.toContain('private-policy-version')
    expect(bridgePayload.consent).not.toContain('customer-specific-preference')
  })

  it('does not create a provider lead context when tracking consent is denied', () => {
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: false,
      analytics: false,
      marketing: false,
      updatedAt: '2026-07-28T00:00:00Z'
    })) + '; path=/'
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', forms: false })
    requests = []

    expect((window as any).xf.captureLeadContext({ eventId: 'denied-provider-submission' })).toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('re-emits a provider candidate with the same ID when a provider retries', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', forms: false })
    requests = []

    const first = (window as any).xf.captureLeadContext({ eventId: '22222222-2222-4222-8222-222222222222' })
    const second = (window as any).xf.captureLeadContext({ eventId: '22222222-2222-4222-8222-222222222222' })

    expect(second).toBe(first)
    expect(requests).toHaveLength(2)
    expect(JSON.parse(requests[0].body).events[0].event_id).toBe(first.browserEventId)
    expect(JSON.parse(requests[1].body).events[0].event_id).toBe(first.browserEventId)
  })

  it('replaces a prototype-shaped caller event ID without skipping the candidate', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', forms: false })
    requests = []

    const context = (window as any).xf.captureLeadContext({ eventId: 'constructor' })

    expect(context.browserEventId).not.toBe('constructor')
    expect(requests).toHaveLength(1)
    expect(JSON.parse(requests[0].body).events[0].event_id).toBe(context.browserEventId)
  })

  it('replaces unsafe caller metadata instead of sending it through the provider bridge', () => {
    document.cookie = '_engagr_id=0400-123-456; path=/'
    document.cookie = '_engagr_session=sk_live_secret; path=/'
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', forms: false })
    requests = []

    const context = (window as any).xf.captureLeadContext({
      eventId: '0400-123-456',
      formId: 'person@example.com',
      formName: 'person@example.com',
      vehicleReference: '0400123456'
    })

    const event = JSON.parse(requests[0].body).events[0]
    expect(context.browserEventId).not.toBe('0400-123-456')
    expect(event.event_id).toBe(context.browserEventId)
    expect(event.event_data).not.toHaveProperty('form_id')
    expect(event.anon_id).toBe(context.browserEventId)
    expect(event.session_id).toBeNull()
    expect(JSON.stringify({ context, event })).not.toMatch(/person@example\.com|0400123456|0400-123-456|sk_live_secret/)
  })
})

describe('Phase B funnel & intent signals', () => {
  let beacons: { url: string, body: string }[]
  let requests: { url: string, body: string }[]
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    window.history.pushState = NATIVE_PUSH_STATE
    document.head.innerHTML = ''
    document.body.innerHTML = ''
    window.history.replaceState({}, '', '/')
    beacons = []
    requests = []
    ;(navigator as any).sendBeacon = vi.fn((url: string, blob: any) => {
      beacons.push({ url, body: blob?._body ?? '' })
      return true
    })
    const RealBlob = globalThis.Blob
    ;(globalThis as any).Blob = class extends RealBlob {
      _body: string
      constructor(parts: any[], opts: any) {
        super(parts, opts)
        this._body = String(parts?.[0] ?? '')
      }
    }
    fetchSpy = vi.fn((url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        requests.push({ url: String(url), body: String(options.body ?? '') })
      }
      return Promise.resolve({ ok: true })
    })
    vi.stubGlobal('fetch', fetchSpy)
    document.cookie = '_xf_consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    localStorage.clear()
    sessionStorage.clear()
  })

  function eventsFrom(reqs: { body: string }[]) {
    return reqs.flatMap(r => JSON.parse(r.body).events)
  }

  it('does not fire return_to_vehicle on a vehicle\'s first-ever visit', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })

    const events = eventsFrom(requests)
    expect(events.find((e: any) => e.event_name === 'return_to_vehicle')).toBeUndefined()
    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    expect(visits['20544']).toBeTruthy()
  })

  it('fires return_to_vehicle when the same vehicle is revisited outside the session window', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true, constants: { sessionMinutes: 30 } })

    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    visits['20544'] = Date.now() - 31 * 60 * 1000
    localStorage.setItem('_xf_vehicle_visits_v1', JSON.stringify(visits))
    requests = []

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')

    const returnEvent = eventsFrom(requests).find((e: any) => e.event_name === 'return_to_vehicle')
    expect(returnEvent).toBeTruthy()
    expect(returnEvent.event_data.vehicle_key).toBe('20544')
    expect(returnEvent.event_data.days_since_last_visit).toBe(0)
  })

  it('does not fire return_to_vehicle when the same vehicle is revisited within the session window', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true, constants: { sessionMinutes: 30 } })
    requests = []

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'return_to_vehicle')).toBeUndefined()
  })

  it('respects returnToVehicleMinDays before firing return_to_vehicle', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({
      writeKey: 'TESTKEY',
      spa: true,
      constants: { sessionMinutes: 30, returnToVehicleMinDays: 2 }
    })

    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    visits['20544'] = Date.now() - 31 * 60 * 1000 // new session, but < 2 days
    localStorage.setItem('_xf_vehicle_visits_v1', JSON.stringify(visits))
    requests = []

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'return_to_vehicle')).toBeUndefined()
  })

  it('data-funnel-signals="false" suppresses return_to_vehicle', () => {
    const script = document.createElement('script')
    document.head.appendChild(script)
    Object.defineProperty(script, 'src', { value: 'https://app.xeroflow.io/track.js' })
    script.setAttribute('data-key', 'TESTKEY')
    script.setAttribute('data-funnel-signals', 'false')
    const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script)

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    expect(visits).toEqual({})

    currentScript.mockRestore()
  })

  it('fires vehicle_comparison when the distinct-vehicle count crosses a threshold', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    requests = []

    window.history.pushState({}, '', '/cars/used-white-2019-toyota-kluger-s20825')

    const comparisonEvent = eventsFrom(requests).find((e: any) => e.event_name === 'vehicle_comparison')
    expect(comparisonEvent).toBeTruthy()
    expect(comparisonEvent.event_data.distinct_vehicles_viewed).toBe(2)
    expect(comparisonEvent.event_data.vehicle_keys).toEqual(['20544', '20825'])
  })

  it('does not re-fire vehicle_comparison for a vehicle already seen this session', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    requests = []

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'vehicle_comparison')).toBeUndefined()
  })

  it('respects a comparisonThresholds override', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', constants: { comparisonThresholds: [1] } })

    const comparisonEvent = eventsFrom(requests).find((e: any) => e.event_name === 'vehicle_comparison')
    expect(comparisonEvent).toBeTruthy()
    expect(comparisonEvent.event_data.distinct_vehicles_viewed).toBe(1)
  })

  it('does not send vehicle_comparison when analytics consent is declined', () => {
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: true, analytics: false, marketing: false, updatedAt: '2026-07-24T00:00:00Z'
    })) + '; path=/'
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    requests = []

    window.history.pushState({}, '', '/cars/used-white-2019-toyota-kluger-s20825')

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'vehicle_comparison')).toBeUndefined()
  })

  it('merges vehicle context into the engagement event on a vehicle page', async () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({
      writeKey: 'TESTKEY',
      constants: { engagementIntervals: [0], engagementCheckMs: 10 }
    })
    requests = []

    await vi.waitFor(() => {
      expect(eventsFrom(requests).some((e: any) => e.event_name === 'engagement')).toBe(true)
    })

    const engagementEvent = eventsFrom(requests).find((e: any) => e.event_name === 'engagement')
    expect(engagementEvent.event_data.vehicle_stock_number).toBe('20544')
    expect(engagementEvent.event_data.duration).toBe(0)
  })

  it('does not merge vehicle context into engagement off a vehicle page', async () => {
    window.history.pushState({}, '', '/about-us')
    loadTag()
    ;(window as any).xf.init({
      writeKey: 'TESTKEY',
      constants: { engagementIntervals: [0], engagementCheckMs: 10 }
    })
    requests = []

    await vi.waitFor(() => {
      expect(eventsFrom(requests).some((e: any) => e.event_name === 'engagement')).toBe(true)
    })

    const engagementEvent = eventsFrom(requests).find((e: any) => e.event_name === 'engagement')
    expect(engagementEvent.event_data.vehicle_stock_number).toBeUndefined()
  })

  it('fires exit_intent once on an upward mouseout past the top of the viewport', () => {
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    document.dispatchEvent(new MouseEvent('mouseout', { clientY: -1, relatedTarget: null }))
    document.dispatchEvent(new MouseEvent('mouseout', { clientY: -1, relatedTarget: null }))

    const exitEvents = eventsFrom(requests).filter((e: any) => e.event_name === 'exit_intent')
    expect(exitEvents).toHaveLength(1)
    expect(exitEvents[0].event_data.is_vehicle_page).toBe(true)
    expect(exitEvents[0].event_data.vehicle_key).toBe('20544')
    expect(exitEvents[0].event_data.path).toBe('/cars/used-black-2021-mercedes-benz-v-class-s20544')
  })

  it('does not fire exit_intent for a mouseout that stays inside the viewport', () => {
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    const child = document.createElement('div')
    document.body.appendChild(child)
    document.dispatchEvent(new MouseEvent('mouseout', { clientY: 50, relatedTarget: child }))

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'exit_intent')).toBeUndefined()
  })

  it('data-funnel-signals="false" suppresses exit_intent', () => {
    // Create a script without data-key to prevent auto-init
    const script = document.createElement('script')
    document.head.appendChild(script)
    Object.defineProperty(script, 'src', { value: 'https://app.xeroflow.io/track.js' })

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', funnelSignals: false })
    requests = []

    document.dispatchEvent(new MouseEvent('mouseout', { clientY: -1, relatedTarget: null }))

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'exit_intent')).toBeUndefined()
  })

  function withMarketingConsent() {
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: true, analytics: true, marketing: true, updatedAt: '2026-07-24T00:00:00Z'
    })) + '; path=/'
  }

  it('fires add_to_wishlist when a wishlist-classed element is clicked', () => {
    withMarketingConsent()
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    const button = document.createElement('button')
    button.className = 'wishlist'
    document.body.appendChild(button)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    const wishlistEvent = eventsFrom(requests).find((e: any) => e.event_name === 'add_to_wishlist')
    expect(wishlistEvent).toBeTruthy()
    expect(wishlistEvent.event_data.vehicle_stock_number).toBe('20544')
  })

  it('fires add_to_wishlist for an aria-label match on a nested icon click', () => {
    withMarketingConsent()
    const wrapper = document.createElement('button')
    wrapper.setAttribute('aria-label', 'Save to Favourites')
    const icon = document.createElement('span')
    icon.className = 'icon-heart'
    wrapper.appendChild(icon)
    document.body.appendChild(wrapper)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    icon.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'add_to_wishlist')).toBeTruthy()
  })

  it('does not fire add_to_wishlist for an unrelated click', () => {
    withMarketingConsent()
    const button = document.createElement('button')
    button.textContent = 'Contact us'
    document.body.appendChild(button)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'add_to_wishlist')).toBeUndefined()
  })

  it('data-funnel-signals="false" suppresses add_to_wishlist', () => {
    withMarketingConsent()
    const script = document.createElement('script')
    document.head.appendChild(script)
    Object.defineProperty(script, 'src', { value: 'https://app.xeroflow.io/track.js' })
    script.setAttribute('data-key', 'TESTKEY')
    script.setAttribute('data-funnel-signals', 'false')
    const currentScript = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script)

    const button = document.createElement('button')
    button.className = 'wishlist'
    document.body.appendChild(button)

    loadTag()
    requests = []
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'add_to_wishlist')).toBeUndefined()

    currentScript.mockRestore()
  })

  it('fires cta_visible when an observed CTA element intersects, and unobserves it after firing', () => {
    const observeSpy = vi.fn()
    const unobserveSpy = vi.fn()
    let capturedCallback: any
    class FakeIntersectionObserver {
      constructor(cb: any) { capturedCallback = cb }
      observe = observeSpy
      unobserve = unobserveSpy
      disconnect = vi.fn()
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    const button = document.createElement('button')
    button.setAttribute('data-cta', 'true')
    button.textContent = 'Get a quote'
    document.body.appendChild(button)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    expect(observeSpy).toHaveBeenCalledWith(button)

    capturedCallback([{ target: button, isIntersecting: true }])

    expect(unobserveSpy).toHaveBeenCalledWith(button)
    const visibleEvent = eventsFrom(requests).find((e: any) => e.event_name === 'cta_visible')
    expect(visibleEvent).toBeTruthy()
    expect(visibleEvent.event_data.text).toBe('Get a quote')

    vi.unstubAllGlobals()
  })

  it('does not fire cta_visible for a non-intersecting entry', () => {
    let capturedCallback: any
    class FakeIntersectionObserver {
      constructor(cb: any) { capturedCallback = cb }
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    const button = document.createElement('button')
    button.setAttribute('data-cta', 'true')
    document.body.appendChild(button)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY' })
    requests = []

    capturedCallback([{ target: button, isIntersecting: false }])

    expect(eventsFrom(requests).find((e: any) => e.event_name === 'cta_visible')).toBeUndefined()

    vi.unstubAllGlobals()
  })

  it('does not throw when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    loadTag()
    expect(() => (window as any).xf.init({ writeKey: 'TESTKEY' })).not.toThrow()
    vi.unstubAllGlobals()
  })

  it('passes a ctaVisibilityThreshold override to the IntersectionObserver', () => {
    const ctorSpy = vi.fn(function (this: any, cb: any) {
      this.observe = vi.fn()
      this.unobserve = vi.fn()
      this.disconnect = vi.fn()
    })
    vi.stubGlobal('IntersectionObserver', ctorSpy)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', constants: { ctaVisibilityThreshold: 0.75 } })

    expect(ctorSpy).toHaveBeenCalledWith(expect.any(Function), { threshold: 0.75 })

    vi.unstubAllGlobals()
  })

  it('the funnel-signals flag disables all six signals together, but generic tracking still works', () => {
    // Uses init({ funnelSignals: false }) directly rather than the
    // data-funnel-signals="false" attribute — that attribute-parsing path
    // is already covered per-signal above (return_to_vehicle, add_to_wishlist).
    withMarketingConsent()
    const observeSpy = vi.fn()
    class FakeIntersectionObserver {
      constructor(_cb: any) {}
      observe = observeSpy
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    // Prime a prior visit so return-to-vehicle *would* fire if the flag were on.
    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    visits['20544'] = Date.now() - 31 * 60 * 1000
    localStorage.setItem('_xf_vehicle_visits_v1', JSON.stringify(visits))

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    const wishlistBtn = document.createElement('button')
    wishlistBtn.className = 'wishlist'
    document.body.appendChild(wishlistBtn)
    const ctaBtn = document.createElement('button')
    ctaBtn.setAttribute('data-cta', 'true')
    document.body.appendChild(ctaBtn)

    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true, funnelSignals: false })
    const initEvents = eventsFrom(requests)
    requests = []

    // Cross-shop trigger: a second distinct vehicle in the same session.
    window.history.pushState({}, '', '/cars/used-white-2019-toyota-kluger-s20825')
    // Return-to-vehicle trigger: navigate back to the primed vehicle, inside
    // the observed window (unlike the init-time visit, which landed in the
    // discarded initEvents above).
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    wishlistBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    document.dispatchEvent(new MouseEvent('mouseout', { clientY: -1, relatedTarget: null }))

    const postActionEvents = eventsFrom(requests)
    const allEvents = [...initEvents, ...postActionEvents]
    expect(postActionEvents.find((e: any) => e.event_name === 'add_to_wishlist')).toBeUndefined()
    expect(postActionEvents.find((e: any) => e.event_name === 'exit_intent')).toBeUndefined()
    expect(postActionEvents.find((e: any) => e.event_name === 'return_to_vehicle')).toBeUndefined()
    expect(postActionEvents.find((e: any) => e.event_name === 'vehicle_comparison')).toBeUndefined()
    expect(postActionEvents.find((e: any) => e.event_name === 'cta_visible')).toBeUndefined()
    // setupCtaVisibilityTracking() never even ran — the observer was never constructed/used.
    expect(observeSpy).not.toHaveBeenCalled()
    // vehicle_view (Phase A, unrelated flag) still fires — the tag isn't fully disabled.
    expect(allEvents.find((e: any) => e.event_name === 'vehicle_view')).toBeTruthy()

    vi.unstubAllGlobals()
  })

  it('all six signals fire when funnel-signals is on (default) and their triggers occur', async () => {
    withMarketingConsent()
    let capturedCallback: any
    const observeSpy = vi.fn()
    class FakeIntersectionObserver {
      constructor(cb: any) { capturedCallback = cb }
      observe = observeSpy
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544')
    const wishlistBtn = document.createElement('button')
    wishlistBtn.className = 'wishlist'
    document.body.appendChild(wishlistBtn)
    const ctaBtn = document.createElement('button')
    ctaBtn.setAttribute('data-cta', 'true')
    ctaBtn.textContent = 'Get a quote'
    document.body.appendChild(ctaBtn)

    loadTag()
    ;(window as any).xf.init({
      writeKey: 'TESTKEY',
      spa: true,
      constants: { engagementIntervals: [0], engagementCheckMs: 10 }
    })

    // Prime return-to-vehicle by back-dating a prior visit outside the session window.
    const visits = JSON.parse(localStorage.getItem('_xf_vehicle_visits_v1') || '{}')
    visits['20544'] = Date.now() - 31 * 60 * 1000
    localStorage.setItem('_xf_vehicle_visits_v1', JSON.stringify(visits))
    requests = []

    window.history.pushState({}, '', '/cars/used-white-2019-toyota-kluger-s20825') // cross-shop #1
    window.history.pushState({}, '', '/cars/used-black-2021-mercedes-benz-v-class-s20544') // return + comparison #2
    wishlistBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    document.dispatchEvent(new MouseEvent('mouseout', { clientY: -1, relatedTarget: null }))
    expect(observeSpy).toHaveBeenCalledWith(ctaBtn)
    capturedCallback([{ target: ctaBtn, isIntersecting: true }])

    await vi.waitFor(() => {
      expect(eventsFrom(requests).some((e: any) => e.event_name === 'engagement')).toBe(true)
    })

    const events = eventsFrom(requests)
    const names = events.map((e: any) => e.event_name)
    expect(names).toContain('vehicle_comparison')
    expect(names).toContain('return_to_vehicle')
    expect(names).toContain('exit_intent')
    expect(names).toContain('add_to_wishlist')
    expect(names).toContain('cta_visible')
    const engagementEvent = events.find((e: any) => e.event_name === 'engagement')
    expect(engagementEvent.event_data.vehicle_stock_number).toBe('20544')

    vi.unstubAllGlobals()
  })

  it('seeds first-party _fbp and _fbc synchronously on cold third-party landing, preserves existing _fbp, and respects marketing opt-out', () => {
    window.history.pushState({}, '', '/cars-for-sale?fbclid=IwThirdPartyClick20261206')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true, dataLayerBridge: true })

    const firstPv = eventsFrom(requests).find((e: any) => e.event_name === 'page_view')
    expect(firstPv).toBeDefined()
    expect(firstPv.attribution.fbp).toMatch(/^fb\.\d+\.\d+\.\d{10}$/)
    expect(firstPv.attribution.fbc).toMatch(/^fb\.\d+\.\d+\.IwThirdPartyClick20261206$/)
    expect(document.cookie).toContain(`_fbp=${firstPv.attribution.fbp}`)
    expect(document.cookie).toContain(`_fbc=${firstPv.attribution.fbc}`)

    // dataLayer bridge carries matching event_id, fbp, and fbc on page_view
    const dlPv = ((window as any).dataLayer || []).find((entry: any) => entry && entry.event === 'page_view')
    expect(dlPv).toMatchObject({
      event: 'page_view',
      event_id: firstPv.event_id,
      fbp: firstPv.attribution.fbp,
      fbc: firstPv.attribution.fbc
    })

    // Existing _fbp is preserved rather than overwritten
    const seededFbp = firstPv.attribution.fbp
    requests = []
    ;(window as any).xf.track('vehicle_view', { vehicle_id: 'STK123' })
    const vv = eventsFrom(requests).find((e: any) => e.event_name === 'vehicle_view')
    expect(vv.attribution.fbp).toBe(seededFbp)

    // Explicit marketing opt-out never writes _fbp or _fbc
    document.cookie = '_fbp=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    document.cookie = '_fbc=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
    document.cookie = '_xf_consent=' + encodeURIComponent(JSON.stringify({
      tracking: true,
      analytics: true,
      marketing: false,
      updatedAt: '2026-12-06T00:00:00Z'
    })) + '; path=/'
    requests = []
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })
    const optOutPv = eventsFrom(requests).find((e: any) => e.event_name === 'page_view')
    expect(optOutPv.attribution.fbp).toBeNull()
    expect(optOutPv.attribution.fbc).toBeNull()
    expect(document.cookie).not.toContain('_fbp=fb.')
    expect(document.cookie).not.toContain('_fbc=fb.')
  })

  it('deduplicates SPA page_view on hashchange and URL percent-encoding/query-order rewrites', () => {
    window.history.pushState({}, '', '/cars-for-sale?filters=Kia%3ASportage%3AGT-Line&fuel=Diesel')
    loadTag()
    ;(window as any).xf.init({ writeKey: 'TESTKEY', spa: true })

    expect(eventsFrom(requests).filter((e: any) => e.event_name === 'page_view')).toHaveLength(1)

    // SPA hydration decodes %3A -> : and reorders query params
    window.history.pushState({}, '', '/cars-for-sale/?fuel=Diesel&filters=Kia:Sportage:GT-Line')
    // Hash-only anchor navigation
    window.history.pushState({}, '', '/cars-for-sale?fuel=Diesel&filters=Kia:Sportage:GT-Line#gallery')
    window.dispatchEvent(new Event('hashchange'))

    expect(eventsFrom(requests).filter((e: any) => e.event_name === 'page_view')).toHaveLength(1)

    // Genuine route change DOES fire a new page_view
    window.history.pushState({}, '', '/cars-for-sale?filters=Kia:Cerato')
    expect(eventsFrom(requests).filter((e: any) => e.event_name === 'page_view')).toHaveLength(2)
  })
})
