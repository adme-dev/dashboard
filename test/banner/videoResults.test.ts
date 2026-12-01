// @vitest-environment happy-dom
import { computed, createApp, defineComponent, h, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import VideoResults from '~~/app/components/banner/VideoResults.client.vue'

const job = (status: string) => ({ jobId: 'job', formatKey: 'ig_port', status, url: status === 'done' ? '/video' : null, error: null, fileSize: null, createdAt: '2026-01-01T00:00:00Z', startedAt: status === 'rendering' ? '2026-01-01T00:01:00Z' : null, updatedAt: '2026-01-01T00:01:30Z' })
const flush = async () => {
  for (let i = 0; i < 5; i++) await nextTick()
}
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('video export recovery UI', () => {
  it('shows pending stages, preserves jobs through failed reads, and recovers completion after reopening', async () => {
    vi.useFakeTimers()
    for (const [key, value] of Object.entries({ computed, ref, reactive, watch, onBeforeUnmount, onMounted })) vi.stubGlobal(key, value)
    vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
    const fetch = vi.fn().mockResolvedValue({ jobs: [job('queued')] })
    vi.stubGlobal('$fetch', fetch)
    const blocked = vi.fn()
    const pendingFormats = vi.fn()
    const props = reactive({ projectId: 'project', clientId: 'client', completed: [], open: true, onBlocked: blocked, onPendingFormats: pendingFormats })
    const root = document.createElement('div')
    const app = createApp({ render: () => h(VideoResults, props) })
    app.component('UButton', defineComponent({ props: ['label'], setup: p => () => h('button', p.label) }))
    app.component('UBadge', defineComponent({ setup: (_, { slots }) => () => h('span', slots.default?.()) }))
    app.component('UProgress', defineComponent({ setup: () => () => h('div', { role: 'progressbar' }) }))
    app.component('UAlert', defineComponent({ props: ['title', 'description'], setup: p => () => h('p', `${p.title} ${p.description}`) }))
    app.mount(root)
    await flush()
    expect(root.textContent).toContain('1 queued')
    expect(root.textContent).toContain('Portrait feed')
    expect(root.textContent).not.toContain('%')
    expect(blocked).toHaveBeenLastCalledWith(false)
    expect(pendingFormats).toHaveBeenLastCalledWith(['ig_port'])
    fetch.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(root.textContent).toContain('temporarily unavailable')
    expect(root.textContent).toContain('1 queued')
    expect(blocked).toHaveBeenLastCalledWith(true)
    fetch.mockResolvedValue({ jobs: [job('rendering')] })
    await vi.advanceTimersByTimeAsync(3000)
    expect(root.textContent).toContain('1 rendering')
    expect(pendingFormats).toHaveBeenLastCalledWith(['ig_port'])
    props.open = false
    await flush()
    const count = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(fetch).toHaveBeenCalledTimes(count)
    fetch.mockResolvedValue({ jobs: [job('done')] })
    props.open = true
    await flush()
    expect(root.textContent).toContain('1 ready')
    expect(root.querySelector('video')?.getAttribute('src')).toBe('/video')
    expect(blocked).toHaveBeenLastCalledWith(false)
    expect(pendingFormats).toHaveBeenLastCalledWith([])
    expect(fetch.mock.calls.every(([url, options]) => url.endsWith('/jobs') && !options.method)).toBe(true)
    app.unmount()
  })
  it('offers authenticated downloads without publishing actions in the library viewer', async () => {
    for (const [key, value] of Object.entries({ computed, ref, reactive, watch, onBeforeUnmount, onMounted })) vi.stubGlobal(key, value)
    vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
    vi.stubGlobal('$fetch', vi.fn().mockResolvedValue({ jobs: [{ ...job('done'), width: 1080, height: 1920 }] }))
    const root = document.createElement('div')
    const app = createApp({ render: () => h(VideoResults, { projectId: 'project', completed: [], open: true, downloadOnly: true }) })
    app.component('UButton', defineComponent({ props: ['label', 'href'], setup: p => () => h(p.href ? 'a' : 'button', { href: p.href }, p.label) }))
    app.component('UBadge', defineComponent({ setup: (_, { slots }) => () => h('span', slots.default?.()) }))
    app.component('UProgress', defineComponent({ setup: () => () => h('div') }))
    app.component('UAlert', defineComponent({ setup: () => () => h('p') }))
    app.mount(root)
    await flush()
    expect(root.textContent).toContain('1080 × 1920')
    expect(root.textContent).toContain('Completed')
    expect(root.textContent).toContain('Download MP4')
    expect(root.querySelector('a[download]')?.hasAttribute('external')).toBe(true)
    expect(root.textContent).not.toContain('Create social draft')
    expect(root.textContent).not.toContain('Assign a client')
    app.unmount()
  })

  it('downloads the selected ready videos in one ZIP', async () => {
    for (const [key, value] of Object.entries({ computed, ref, reactive, watch, onBeforeUnmount, onMounted })) vi.stubGlobal(key, value)
    vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
    vi.stubGlobal('$fetch', vi.fn().mockResolvedValue({ jobs: [
      { ...job('done'), jobId: 'square', formatKey: 'ig_sq', url: '/square' },
      { ...job('done'), jobId: 'story', formatKey: 'ig_story', url: '/story' },
      { ...job('done'), jobId: 'landscape', formatKey: 'ig_land', url: '/landscape' },
      { ...job('rendering'), jobId: 'pending' }
    ] }))
    const fetchVideo = vi.fn(async (url: string) => new Response(url, { headers: { 'content-type': 'video/mp4' } }))
    vi.stubGlobal('fetch', fetchVideo)
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:videos')
    const clickDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const root = document.createElement('div')
    const app = createApp({ render: () => h(VideoResults, { projectId: 'project', projectName: 'Northern RAM', completed: [], open: true, downloadOnly: true }) })
    app.component('UButton', defineComponent({ props: ['label'], emits: ['click'], setup: (p, { emit }) => () => h('button', { onClick: () => emit('click') }, p.label) }))
    app.component('UCheckbox', defineComponent({
      props: ['modelValue', 'label'],
      emits: ['update:modelValue'],
      setup: (p, { emit }) => () => h('input', {
        'type': 'checkbox',
        'checked': p.modelValue === true,
        'aria-label': p.label,
        'onChange': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).checked)
      })
    }))
    app.component('UBadge', defineComponent({ setup: (_, { slots }) => () => h('span', slots.default?.()) }))
    app.component('UProgress', defineComponent({ setup: () => () => h('div') }))
    app.component('UAlert', defineComponent({ setup: () => () => h('p') }))
    app.mount(root)
    try {
      await flush()
      const [selectAll, , , landscape] = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
      expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(4)
      selectAll!.checked = true
      selectAll!.dispatchEvent(new Event('change'))
      await nextTick()
      landscape!.checked = false
      landscape!.dispatchEvent(new Event('change'))
      await nextTick()
      const download = [...root.querySelectorAll('button')].find(button => button.textContent === 'Download 2 as ZIP')
      expect(download).toBeDefined()
      download!.click()
      await vi.waitFor(() => expect(clickDownload).toHaveBeenCalledOnce())
      expect(fetchVideo.mock.calls).toEqual([['/square'], ['/story']])
      expect(clickDownload.mock.contexts[0]).toHaveProperty('download', 'Northern RAM-mp4.zip')
      const archive = await JSZip.loadAsync(await (createUrl.mock.calls[0]![0] as Blob).arrayBuffer())
      expect(Object.keys(archive.files)).toEqual(['ig_sq-square.mp4', 'ig_story-story.mp4'])
      expect(await archive.file('ig_story-story.mp4')?.async('string')).toBe('/story')
    } finally {
      app.unmount()
    }
  })
})
