import { describe, expect, it } from 'vitest'
import { buildGa4ReportDimensions, type Ga4DimensionRow } from '~~/server/utils/ga4AiAssistants'

function row(
  dimension_type: string,
  dimension_value: string,
  metrics: Partial<Ga4DimensionRow> = {}
): Ga4DimensionRow {
  return {
    dimension_type,
    dimension_value,
    sessions: 1,
    engaged_sessions: 0,
    new_users: 0,
    key_events: 0,
    avg_session_duration: null,
    ...metrics
  }
}

describe('GA4 report dimensions', () => {
  it.each([
    ['chatgpt.com / ai-assistant', 'chatgpt', 'ChatGPT', 'OpenAI'],
    [' CHATGPT.COM / referral ', 'chatgpt', 'ChatGPT', 'OpenAI'],
    ['chatgpt / referral', 'chatgpt', 'ChatGPT', 'OpenAI'],
    ['chat.openai.com / referral', 'chatgpt', 'ChatGPT', 'OpenAI'],
    ['openai.com / referral', 'chatgpt', 'ChatGPT', 'OpenAI'],
    ['gemini.google.com / ai-assistant', 'gemini', 'Google Gemini', 'Google'],
    ['bard.google.com / referral', 'gemini', 'Google Gemini', 'Google'],
    ['gemini / referral', 'gemini', 'Google Gemini', 'Google'],
    ['copilot.microsoft.com / ai-assistant', 'copilot', 'Microsoft Copilot', 'Microsoft'],
    ['copilot.com / referral', 'copilot', 'Microsoft Copilot', 'Microsoft'],
    ['copilot / referral', 'copilot', 'Microsoft Copilot', 'Microsoft'],
    ['bing.com/chat / referral', 'copilot', 'Microsoft Copilot', 'Microsoft'],
    ['perplexity.ai / ai-assistant', 'perplexity', 'Perplexity', 'Perplexity'],
    ['perplexity / referral', 'perplexity', 'Perplexity', 'Perplexity'],
    ['claude.ai / ai-assistant', 'claude', 'Claude', 'Anthropic'],
    ['anthropic.com / referral', 'claude', 'Claude', 'Anthropic'],
    ['claude / referral', 'claude', 'Claude', 'Anthropic'],
    ['chat.deepseek.com / referral', 'deepseek', 'DeepSeek', 'DeepSeek'],
    ['deepseek.com / referral', 'deepseek', 'DeepSeek', 'DeepSeek'],
    ['deepseek / referral', 'deepseek', 'DeepSeek', 'DeepSeek'],
    ['grok.com / referral', 'grok', 'Grok', 'xAI'],
    ['grok / referral', 'grok', 'Grok', 'xAI'],
    ['x.ai / referral', 'grok', 'Grok', 'xAI'],
    ['meta.ai / referral', 'meta_ai', 'Meta AI', 'Meta'],
    ['poe.com / referral', 'poe', 'Poe', 'Quora'],
    ['you.com / referral', 'you', 'You.com', 'You.com'],
    ['foo.ai / ai-assistant', 'other_ai', 'foo.ai', 'AI Assistant']
  ])('classifies %s by exact source or medium', (value, key, name, vendor) => {
    const { aiAssistants } = buildGa4ReportDimensions([row('sourceMedium', value)])
    expect(aiAssistants.assistants).toEqual([
      expect.objectContaining({ key, name, vendor, sources: [value] })
    ])
  })

  it('excludes ordinary referrers, lookalike hosts and landing pages from AI traffic', () => {
    const { aiAssistants, topLandingPages } = buildGa4ReportDimensions([
      row('sourceMedium', 'google / organic'),
      row('sourceMedium', 'bing.com / referral'),
      row('sourceMedium', 'chatgpt.com.example.test / referral'),
      row('sourceMedium', 'foo.ai / not-ai-assistant'),
      row('landingPage', '/vehicles/sample-model?color=gemini'),
      row('landingPage', 'chatgpt.com / ai-assistant'),
      row('campaign', 'claude.ai / ai-assistant')
    ])
    expect(aiAssistants).toEqual({ totalSessions: 0, engagedSessions: 0, engagementRate: null, keyEvents: 0, assistants: [] })
    expect(topLandingPages).toHaveLength(2)
  })

  it('weights available duration by sessions and aggregates engagement, shares and raw sources', () => {
    const { aiAssistants } = buildGa4ReportDimensions([
      row('sourceMedium', 'chatgpt.com / referral', { sessions: 2, engaged_sessions: 1, new_users: 1, key_events: 0.5, avg_session_duration: 20 }),
      row('sourceMedium', 'chatgpt.com / ai-assistant', { sessions: 5, engaged_sessions: 5, new_users: 4, key_events: 2, avg_session_duration: 5, duration_sessions: 3 }),
      row('sourceMedium', 'chatgpt.com / referral', { sessions: 1, engaged_sessions: 0 }),
      row('sourceMedium', 'gemini / referral', { sessions: 3, engaged_sessions: 1, key_events: 1 })
    ])
    expect(aiAssistants).toEqual({
      totalSessions: 11,
      engagedSessions: 7,
      engagementRate: 63.64,
      keyEvents: 3.5,
      assistants: [
        {
          key: 'chatgpt',
          name: 'ChatGPT',
          vendor: 'OpenAI',
          sessions: 8,
          sharePct: 72.73,
          engagedSessions: 6,
          engagementRate: 75,
          avgSessionDuration: 11,
          newUsers: 5,
          keyEvents: 2.5,
          sources: ['chatgpt.com / ai-assistant', 'chatgpt.com / referral']
        },
        expect.objectContaining({ key: 'gemini', sharePct: 27.27, engagementRate: 33.33, avgSessionDuration: null })
      ]
    })
  })

  it('orders assistants by sessions, engagement, and name and uses a stable label for other sources', () => {
    const input = [
      row('sourceMedium', 'z.example / ai-assistant', { sessions: 0, avg_session_duration: 20 }),
      row('sourceMedium', 'a.example / ai-assistant', { sessions: 0 }),
      row('sourceMedium', 'gemini / referral'),
      row('sourceMedium', 'claude / referral'),
      row('sourceMedium', 'chatgpt / referral', { engaged_sessions: 1 })
    ]
    const { assistants } = buildGa4ReportDimensions(input).aiAssistants
    expect(assistants.map(a => a.key)).toEqual(['chatgpt', 'claude', 'gemini', 'other_ai'])
    expect(assistants[3]).toMatchObject({ name: 'a.example', engagementRate: null, avgSessionDuration: null })
    expect(buildGa4ReportDimensions(input.toReversed()).aiAssistants.assistants).toEqual(assistants)
  })

  it('groups devices, ranks eight landing pages after aggregation, and handles zero counts', () => {
    const { devices, topLandingPages } = buildGa4ReportDimensions([
      row('device', 'desktop', { sessions: 5, engaged_sessions: 3, key_events: 1 }),
      row('device', 'mobile', { sessions: 8, engaged_sessions: 4, key_events: 2 }),
      row('device', 'desktop', { sessions: 1, engaged_sessions: 1, key_events: 0.5 }),
      row('device', 'tablet', { sessions: 0 }),
      ...Array.from({ length: 9 }, (_, i) => row('landingPage', `/page-${i + 1}`, { sessions: i + 1 })),
      row('landingPage', '/offers', { sessions: 4, engaged_sessions: 2, avg_session_duration: 3 }),
      row('landingPage', '/offers', { sessions: 6, engaged_sessions: 3, key_events: 2, avg_session_duration: 15.3 })
    ])
    expect(devices).toEqual([
      { device: 'mobile', sessions: 8, sharePct: 57.14, engagedSessions: 4, engagementRate: 50, keyEvents: 2 },
      { device: 'desktop', sessions: 6, sharePct: 42.86, engagedSessions: 4, engagementRate: 66.67, keyEvents: 1.5 },
      { device: 'tablet', sessions: 0, sharePct: 0, engagedSessions: 0, engagementRate: null, keyEvents: 0 }
    ])
    expect(topLandingPages.map(page => page.path)).toEqual([
      '/offers', '/page-9', '/page-8', '/page-7', '/page-6', '/page-5', '/page-4', '/page-3'
    ])
    expect(topLandingPages[0]).toEqual({
      path: '/offers', sessions: 10, engagedSessions: 5, engagementRate: 50, avgSessionDuration: 10.4, keyEvents: 2
    })
  })

  it('returns empty breakdowns and zero totals when no dimension rows are stored', () => {
    expect(buildGa4ReportDimensions([])).toEqual({
      aiAssistants: { totalSessions: 0, engagedSessions: 0, engagementRate: null, keyEvents: 0, assistants: [] },
      devices: [],
      topLandingPages: []
    })
    const { aiAssistants, devices } = buildGa4ReportDimensions([
      row('sourceMedium', 'chatgpt / referral', { sessions: 0 }),
      row('device', 'desktop', { sessions: 0 })
    ])
    expect(aiAssistants.assistants[0]?.sharePct).toBeNull()
    expect(devices[0]?.sharePct).toBeNull()
  })
})
