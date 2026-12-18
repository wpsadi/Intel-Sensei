import { describe, expect, it, vi } from 'vitest'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}
const replies: { text: string; finish: 'stop' | 'length' }[] = []
const prompts: unknown[][] = []

vi.mock('@/ai/providers', async () => {
  const { MockLanguageModelV3: Mock, simulateReadableStream: simulate } = await import('ai/test')
  const model = new Mock({
    doGenerate: async () => ({
      content: [{ type: 'text', text: '[]' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage,
      warnings: [],
    }),
    doStream: async (options) => {
      prompts.push(options.prompt as unknown[])
      const reply = replies.shift()!
      return {
        stream: simulate({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: reply.text },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: reply.finish, raw: reply.finish }, usage },
          ],
        }),
      }
    },
  })
  const chat = { provider: 'openai', model: 'm', key: 'k' }
  return {
    AI_MODELS: { chat, title: { ...chat, key: '' }, chatModel: model },
    languageModel: () => model,
    minimalThinking: () => undefined,
    thinkingSummary: () => undefined,
    toolSelectorChoice: () => chat,
  }
})

import { chatWithSensei } from './chat'

describe('chatWithSensei', () => {
  it('continues a reply that the output limit cut off, and returns all of it', async () => {
    replies.push({ text: 'The first part, ', finish: 'length' }, { text: 'and the rest.', finish: 'stop' })
    let shown = ''
    const reply = await chatWithSensei([{ role: 'user', content: 'tell me a lot' }], (soFar) => (shown = soFar))
    expect(reply).toBe('The first part, and the rest.')
    expect(shown).toBe('The first part, and the rest.')
    expect(prompts).toHaveLength(2)
    expect(JSON.stringify(prompts[1])).toContain('The first part, ')
    expect(JSON.stringify(prompts[1])).toContain('Resume directly where it stopped')
  })

  it('answers a normal reply in one request', async () => {
    prompts.length = 0
    replies.push({ text: 'Hi.', finish: 'stop' })
    expect(await chatWithSensei([{ role: 'user', content: 'hi' }], () => {})).toBe('Hi.')
    expect(prompts).toHaveLength(1)
  })
})
