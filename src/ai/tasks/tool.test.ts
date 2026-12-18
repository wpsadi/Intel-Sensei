import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { StreamPart } from '@/ai/worker/client'

const stream = vi.hoisted(() => ({ parts: [] as StreamPart[], started: [] as unknown[] }))

vi.mock('@/ai/providers', () => ({
  AI_MODELS: { chat: { provider: 'openai', key: 'k', model: 'm' } },
  thinkingSummary: () => undefined,
}))
vi.mock('@/ai/sandbox/client', () => ({ holdSandbox: () => () => {} }))
vi.mock('@/ai/tools/general', () => ({
  GENERAL_INSTRUCTIONS: '',
  createGeneralTools: () => ({}),
  localTools: async () => ({ specs: {}, has: () => false, call: async () => '' }),
}))
vi.mock('@/ai/worker/client', () => ({
  streamInWorker: async (start: unknown, opts: { onPart: (p: StreamPart) => void }) => {
    stream.started.push(start)
    for (const part of stream.parts) opts.onPart(part)
    return { type: 'done' }
  },
}))

import { useAgentTasks } from './store'
import { MAX_RUNNING_TASKS, createTaskTool, runTask } from './tool'

const call = (tool: ReturnType<typeof createTaskTool>, input: { title: string; instructions: string }, id = 't1') =>
  tool.execute!(input as never, { toolCallId: id, messages: [], abortSignal: new AbortController().signal } as never)

describe('background tasks', () => {
  beforeEach(() => {
    useAgentTasks.setState({ tasks: {} })
    stream.started = []
    stream.parts = [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'webSearch', input: { query: 'cats' } },
      { type: 'tool-result', toolCallId: 'c1', toolName: 'webSearch', output: 'lots of json' },
      { type: 'text-delta', text: 'Cats are ' },
      { type: 'text-delta', text: 'great.' },
    ] as StreamPart[]
  })

  it('runs the agent, records its steps, and returns its report', async () => {
    const result = await call(createTaskTool('chat-1'), { title: 'Cats', instructions: 'Find out about cats' })
    expect(result).toBe('Cats are great.')
    const task = useAgentTasks.getState().tasks.t1
    expect(task).toMatchObject({ scope: 'chat-1', title: 'Cats', status: 'done', result: 'Cats are great.' })
    expect(task.steps).toHaveLength(1)
    expect(task.steps[0].status).toBe('done')
    // The raw output is not kept on the step.
    expect(JSON.stringify(task.steps)).not.toContain('lots of json')
    expect(task.endedAt).toBeDefined()
  })

  it('gives the agent only the instructions it was handed, with no way to ask or start tasks', async () => {
    await call(createTaskTool('chat-1'), { title: 'Cats', instructions: 'Find out about cats' })
    const start = stream.started[0] as { messages: unknown[]; tools: Record<string, unknown> }
    expect(start.messages).toEqual([{ role: 'user', content: 'Find out about cats' }])
    expect(start.tools.startTask).toBeUndefined()
    expect(start.tools.askUser).toBeUndefined()
  })

  it('reports a failure as text instead of throwing', async () => {
    stream.parts = [{ type: 'error', error: 'boom' } as StreamPart]
    const result = await call(createTaskTool('chat-1'), { title: 'x', instructions: 'y' })
    expect(result).toContain('boom')
    expect(useAgentTasks.getState().tasks.t1.status).toBe('failed')
  })

  it('marks a stopped task as stopped', async () => {
    const abort = new AbortController()
    abort.abort()
    const result = await runTask({ id: 'a', scope: 's', title: 't', instructions: 'i' }, abort.signal)
    expect(result).toContain('stopped')
    expect(useAgentTasks.getState().tasks.a.status).toBe('stopped')
  })

  it('refuses to start more than the limit at once in one chat', async () => {
    for (let i = 0; i < MAX_RUNNING_TASKS; i++) useAgentTasks.getState().begin({ id: `r${i}`, scope: 'chat-1', title: 'busy' })
    expect(await call(createTaskTool('chat-1'), { title: 'x', instructions: 'y' })).toContain('Not started')
    // Another chat is not affected.
    expect(await call(createTaskTool('chat-2'), { title: 'x', instructions: 'y' }, 't2')).toBe('Cats are great.')
  })
})
