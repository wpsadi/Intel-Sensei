import type { ModelMessage } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { describe, expect, it } from 'vitest'

import {
  CLEARED_RESULT,
  clearOldToolResults,
  createContextManager,
  cutPoint,
  droppedMessage,
  formatSummary,
  summaryMessage,
} from './context'

const call = (id: string, toolName: string): ModelMessage => ({
  role: 'assistant',
  content: [{ type: 'tool-call', toolCallId: id, toolName, input: {} }],
})
const result = (id: string, toolName: string, value: string): ModelMessage => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: id, toolName, output: { type: 'text', value } }],
})
const outputOf = (message: ModelMessage) => (message.content as { output: { value: string } }[])[0].output.value

describe('clearOldToolResults', () => {
  const big = 'x'.repeat(2_000)
  const history = (): ModelMessage[] => [
    { role: 'user', content: 'go' },
    ...Array.from({ length: 8 }, (_, i) => [call(`c${i}`, 'read_note'), result(`c${i}`, 'read_note', big)]).flat(),
  ]

  it('clears bulky old results, keeps the newest, and keeps every call', () => {
    const cleared = clearOldToolResults(history(), 3)
    const results = cleared.filter((m) => m.role === 'tool')
    expect(results.map(outputOf)).toEqual([...Array(5).fill(CLEARED_RESULT), big, big, big])
    expect(cleared.filter((m) => m.role === 'assistant')).toHaveLength(8)
  })

  it('returns the same array when nothing is worth clearing', () => {
    const small: ModelMessage[] = [{ role: 'user', content: 'hi' }, call('a', 'read_note'), result('a', 'read_note', 'ok')]
    expect(clearOldToolResults(small, 1)).toBe(small)
    const few = history().slice(0, 5)
    expect(clearOldToolResults(few, 5)).toBe(few)
  })

  it("never clears the model's own bookkeeping", () => {
    const messages: ModelMessage[] = [call('t', 'seeTodoList'), result('t', 'seeTodoList', big), ...history().slice(1)]
    expect(outputOf(clearOldToolResults(messages, 2)[1])).toBe(big)
  })

  it('does not change the messages it was given', () => {
    const original = history()
    clearOldToolResults(original, 1)
    expect(outputOf(original[2])).toBe(big)
  })
})

describe('cutPoint', () => {
  it('keeps the tail and never starts it on a tool result', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'a' },
      call('1', 't'),
      result('1', 't', 'r'),
      call('2', 't'),
      result('2', 't', 'r'),
      { role: 'user', content: 'b' },
    ]
    const cut = cutPoint(messages, 2)
    expect(messages[cut].role).not.toBe('tool')
    expect(cut).toBeGreaterThan(0)
    expect(cut).toBeLessThan(messages.length)
  })
})

describe('summaries', () => {
  it('drops the scratchpad and unwraps the summary', () => {
    expect(formatSummary('<analysis>thinking</analysis>\n\n<summary>\n1. Request: x\n</summary>')).toBe('1. Request: x')
    expect(formatSummary('just text')).toBe('just text')
  })

  it('tells the model to carry on without ceremony', () => {
    const text = summaryMessage('S').content as string
    expect(text).toContain('S')
    expect(text).toMatch(/without asking/)
    expect(text).toMatch(/Do not acknowledge/)
    expect(droppedMessage(7).content).toContain('7 oldest')
  })
})

describe('createContextManager', () => {
  const big = 'x'.repeat(4_000)
  // Each pair is ~1k tokens by the estimate; the limit below puts clearing and summarising a few pairs apart.
  const pairs = (n: number): ModelMessage[] =>
    Array.from({ length: n }, (_, i) => [call(`p${i}`, 'read_note'), result(`p${i}`, 'read_note', big)]).flat()
  const user = (text: string): ModelMessage => ({ role: 'user', content: text })
  const model = (reply: string | Error) =>
    new MockLanguageModelV3({
      doGenerate: async () => {
        if (reply instanceof Error) throw reply
        return {
          content: [{ type: 'text', text: reply }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 5, text: 5, reasoning: 0 },
          },
          warnings: [],
        }
      },
    })

  it('keeps a steering message in the history on the steps after it arrived', async () => {
    const manager = createContextManager({ model: model('unused') })
    const first = [user('start')]
    const seen = await manager.prepare({ messages: first, steps: [] }, [user('also do X')])
    expect(seen.map((m) => m.content)).toEqual(['start', 'also do X'])
    // The SDK's next step starts again from its own messages plus the step's output.
    const next = [...first, call('c', 't')]
    const again = await manager.prepare({ messages: next, steps: [] })
    expect(again.map((m) => (typeof m.content === 'string' ? m.content : 'call'))).toEqual(['start', 'also do X', 'call'])
    expect(manager.latest).toBe(again)
  })

  it('changes nothing, and says so, while the history is small', async () => {
    const manager = createContextManager({ model: model('unused'), limit: 1_000_000 })
    const messages = [user('hi'), ...pairs(2)]
    expect(await manager.prepare({ messages, steps: [] })).toBe(messages)
    expect(manager.latest).toBeNull()
  })

  it('clears old tool output before it summarises anything', async () => {
    const compacted: number[] = []
    const manager = createContextManager({ model: model('never used'), limit: 12_000, onCompacted: () => compacted.push(1) })
    const messages = [user('go'), ...pairs(8)]
    const prepared = await manager.prepare({ messages, steps: [] })
    expect(compacted).toEqual([])
    expect(JSON.stringify(prepared)).toContain(CLEARED_RESULT)
    expect(prepared.filter((m) => m.role === 'assistant')).toHaveLength(8)
  })

  it('summarises when clearing is not enough, and the summary tells the model to carry on', async () => {
    const spent: unknown[] = []
    const compacted: [number, number][] = []
    const manager = createContextManager({
      model: model('<analysis>draft</analysis><summary>1. Request: edit the note</summary>'),
      limit: 3_000,
      onSpend: (usage) => spent.push(usage),
      onCompacted: (before, after) => compacted.push([before, after]),
    })
    const prepared = await manager.prepare({ messages: [user('go'), ...pairs(8)], steps: [] })
    expect(prepared[0].content).toContain('1. Request: edit the note')
    expect(prepared[0].content).not.toContain('draft')
    expect(prepared.at(-1)?.role).toBe('tool')
    expect(spent).toHaveLength(1)
    expect(compacted[0][1]).toBeLessThan(compacted[0][0])
  })

  it('keeps going with the newest messages when the summary cannot be made', async () => {
    const manager = createContextManager({ model: model(new Error('prompt is too long')), limit: 3_000 })
    const prepared = await manager.prepare({ messages: [user('go'), ...pairs(8)], steps: [] })
    expect(prepared[0].content).toContain('could not be summarised')
    expect(prepared.length).toBeLessThan(17)
  })

  it('passes an abort through instead of hiding it', async () => {
    const controller = new AbortController()
    controller.abort()
    const manager = createContextManager({ model: model(new Error('aborted')), limit: 3_000, signal: controller.signal })
    await expect(manager.prepare({ messages: [user('go'), ...pairs(8)], steps: [] })).rejects.toThrow()
  })
})
