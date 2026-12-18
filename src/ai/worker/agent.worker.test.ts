import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { FromWorker } from './protocol'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

/** Each call of the mock model answers with the next scripted reply. */
const replies: { text: string; finish: 'stop' | 'length' }[] = []
const prompts: unknown[][] = []
const model = new MockLanguageModelV3({
  doStream: async (options) => {
    prompts.push(options.prompt as unknown[])
    const reply = replies.shift()!
    return {
      stream: simulateReadableStream({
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
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: () => () => model }))

const posted: FromWorker[] = []
let send: (message: unknown) => void

beforeAll(async () => {
  const scope = globalThis as unknown as { self: { postMessage: (m: FromWorker) => void; onmessage?: (e: { data: unknown }) => void } }
  scope.self = { postMessage: (m) => posted.push(m) }
  await import('./agent.worker')
  send = (data) => scope.self.onmessage!({ data })
})

const start = (runId: string) =>
  send({
    type: 'start',
    runId,
    provider: 'openai',
    key: 'k',
    model: 'm',
    instructions: 'be brief',
    tools: {},
    messages: [{ role: 'user', content: 'write a long answer' }],
  })

const finished = (runId: string) =>
  vi.waitFor(() => {
    const done = posted.find((m) => m.type === 'done' && m.runId === runId)
    if (!done) throw new Error('not done')
    return done as Extract<FromWorker, { type: 'done' }>
  })

describe('agent worker', () => {
  it('continues a reply that was cut off at the output limit', async () => {
    replies.push({ text: 'First half, ', finish: 'length' }, { text: 'second half.', finish: 'stop' })
    start('cut')
    const done = await finished('cut')
    const text = posted
      .flatMap((m) => (m.type === 'part' && m.runId === 'cut' && m.part.type === 'text-delta' ? [m.part.text] : []))
      .join('')
    expect(text).toBe('First half, second half.')
    expect(done.error).toBeUndefined()
    expect(done.replaced).toBe(true)
    // The second request carried the cut-off reply and the instruction to resume.
    expect(JSON.stringify(prompts.at(-1))).toContain('First half, ')
    expect(JSON.stringify(prompts.at(-1))).toContain('Resume directly where it stopped')
  })

  it('does not loop forever on a model that is always cut off', async () => {
    prompts.length = 0
    for (let i = 0; i < 10; i++) replies.push({ text: `part${i} `, finish: 'length' })
    start('always')
    const done = await finished('always')
    expect(done.error).toBeUndefined()
    expect(prompts).toHaveLength(4)
    replies.length = 0
  })

  it('finishes a normal reply in one request without marking the history replaced', async () => {
    prompts.length = 0
    replies.push({ text: 'ok', finish: 'stop' })
    start('plain')
    const done = await finished('plain')
    expect(prompts).toHaveLength(1)
    expect(done.replaced).toBeUndefined()
    expect(done.messages.at(-1)?.role).toBe('assistant')
  })
})
