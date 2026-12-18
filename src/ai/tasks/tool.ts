import { type Tool, tool } from 'ai'
import { z } from 'zod'

import { OPERATING_RULES } from '@/ai/operating-rules'
import { AI_MODELS, thinkingSummary } from '@/ai/providers'
import { holdSandbox } from '@/ai/sandbox/client'
import { GENERAL_INSTRUCTIONS, createGeneralTools, localTools } from '@/ai/tools/general'
import { thinkingOnly } from '@/ai/utils/thinking'
import { describeToolCall } from '@/ai/utils/tool-steps'
import { streamInWorker } from '@/ai/worker/client'
import { capToolResult } from '@/ai/worker/tool-result'
import { SNOTE_AGENT_CONTEXT_LIMIT } from '@/constants/ai'
import type { ChatToolStep } from '@/features/note/db/types'

import { type AgentTask, useAgentTasks } from './store'

/** The most agents one chat may have working at once. */
export const MAX_RUNNING_TASKS = 5

/** Added to the instructions of any agent that can start tasks, text or voice. */
export const TASK_INSTRUCTIONS = `Tasks: startTask hands a self-contained job to a background agent that has web search, scraping and the sandbox, and returns what it found. Use it for research or work that can go on without the user or without you: gathering information from several places, comparing options, long reading, building a file. Start several in one go when the jobs do not depend on each other. Write the instructions as if to a colleague who sees nothing of this conversation: the goal, the details it needs, and what to bring back. A task cannot ask the user anything, cannot start tasks of its own and cannot see this chat. Do not use it for something you can answer or do directly in a step or two. The user sees each task working in the chat. Never claim a task found something before its result has come back.`

const TASK_SYSTEM = `You are a background agent doing one task for Sensei. You work alone: you cannot ask the user or anyone a question, so decide sensibly and say what you assumed. You have web search, scraping and a sandbox. Finish the whole job, then reply with a complete report: what you did, what you found, and anything the caller must check. The caller sees only that final reply, so include every detail it needs, with links for facts from the web.`

const MAX_TASK_STEPS = 40

/**
 * Runs one background agent and keeps its progress in the task store. Resolves with its final report; a failure or a
 * stop comes back as text for the caller, never as a throw, so one broken task does not take the others down.
 */
export async function runTask(
  { id, scope, title, instructions }: { id: string; scope: string; title: string; instructions: string },
  signal: AbortSignal,
): Promise<string> {
  const store = useAgentTasks.getState()
  store.begin({ id, scope, title })
  const picked = AI_MODELS.chat
  if (!picked.key) {
    const message = 'Add a key for the chat provider in Settings → AI providers.'
    store.patch(id, { status: 'failed', result: message, endedAt: Date.now() })
    return `The task could not start. ${message}`
  }
  let steps: ChatToolStep[] = []
  let thoughts = ''
  let report = ''
  let failure: string | undefined
  const setStep = (step: ChatToolStep) => {
    const previous = steps.find((s) => s.id === step.id)
    step = { ...step, at: previous?.at ?? thinkingOnly(thoughts).length }
    steps = previous ? steps.map((s) => (s.id === step.id ? step : s)) : [...steps, step]
    useAgentTasks.getState().patch(id, { steps })
  }
  const local = await localTools(createGeneralTools({ session: `task-${id}` }))
  const releaseSandbox = holdSandbox()
  try {
    const done = await streamInWorker(
      {
        provider: picked.provider,
        key: picked.key,
        baseURL: picked.baseURL,
        model: picked.model,
        instructions: [TASK_SYSTEM, OPERATING_RULES, GENERAL_INSTRUCTIONS].join('\n\n'),
        tools: local.specs,
        maxSteps: MAX_TASK_STEPS,
        messages: [{ role: 'user', content: instructions }],
        contextLimit: SNOTE_AGENT_CONTEXT_LIMIT,
        providerOptions: thinkingSummary(picked.provider),
      },
      {
        signal,
        execTool: (name, args) => local.call(name, args, signal),
        onPart: (part) => {
          if (part.type === 'text-delta') report += part.text
          else if (part.type === 'reasoning-start') {
            if (thoughts) thoughts += '\n\n'
          } else if (part.type === 'reasoning-delta') {
            thoughts += part.text
            useAgentTasks.getState().patch(id, { reasoning: thinkingOnly(thoughts) })
          } else if (part.type === 'tool-call') {
            const { label, detail } = describeToolCall(part.toolName, (part.input ?? {}) as Record<string, unknown>)
            setStep({ id: part.toolCallId, name: part.toolName, label, detail, status: 'running' })
          } else if (part.type === 'tool-result') {
            const previous = steps.find((s) => s.id === part.toolCallId)
            const failed = /"isError":\s*true/.test(JSON.stringify(part.output ?? ''))
            setStep({
              id: part.toolCallId,
              name: part.toolName,
              label: previous?.label ?? part.toolName,
              detail: failed ? 'Failed' : previous?.detail,
              status: failed ? 'failed' : 'done',
            })
          } else if (part.type === 'tool-error') {
            const previous = steps.find((s) => s.id === part.toolCallId)
            setStep({
              id: part.toolCallId,
              name: part.toolName,
              label: previous?.label ?? part.toolName,
              detail: String(part.error),
              status: 'failed',
            })
          } else if (part.type === 'error') failure = String(part.error)
        },
      },
    )
    void done
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  } finally {
    releaseSandbox()
  }
  const stopped = signal.aborted
  const text = report.trim()
  const status: AgentTask['status'] = stopped ? 'stopped' : failure && !text ? 'failed' : 'done'
  const result = stopped
    ? 'The task was stopped before it finished.'
    : status === 'failed'
      ? `The task failed: ${failure}`
      : text || 'The task finished without a report.'
  // Running steps that never got a result end with the task.
  steps = steps.map((s) => (s.status === 'running' ? { ...s, status: stopped ? 'failed' : 'done' } : s))
  useAgentTasks.getState().patch(id, { status, steps, result, endedAt: Date.now() })
  return result
}

const taskSchema = z.object({
  title: z.string().min(1).max(80).describe('A few words naming the job, shown to the user while it runs'),
  instructions: z.string().min(1).describe('Everything the agent needs: the goal, the details, and what to bring back'),
})

const controllers = new Map<string, AbortController>()

/** Stops one running agent, as the user asks from its card. */
export const stopTask = (id: string) => controllers.get(id)?.abort()

/**
 * `startTask`: starts a background agent and returns its report. The chat shows it working. Several can run at once
 * when the caller starts them together.
 *
 * `detached` is for a voice call: the call cancels its tool calls whenever the user talks over it and when it ends, and
 * an agent that was started for the user must not die with them. Its card has a stop button instead.
 */
export const createTaskTool = (scope: string, { detached = false }: { detached?: boolean } = {}): Tool =>
  tool({
    description:
      'Start a background agent for a self-contained job (research, comparison, gathering, building a file) and get its written report. It has web search, scraping and the sandbox; it cannot ask the user questions or start tasks. Start independent jobs together.',
    inputSchema: taskSchema,
    execute: async ({ title, instructions }, { toolCallId, abortSignal }) => {
      const running = Object.values(useAgentTasks.getState().tasks).filter((t) => t.scope === scope && t.status === 'running').length
      if (running >= MAX_RUNNING_TASKS)
        return `Not started: ${running} tasks are already running here. Wait for one to finish, or do this job yourself.`
      const own = new AbortController()
      controllers.set(toolCallId, own)
      if (!detached) {
        if (abortSignal?.aborted) own.abort()
        else abortSignal?.addEventListener('abort', () => own.abort(), { once: true })
      }
      try {
        return capToolResult(await runTask({ id: toolCallId, scope, title, instructions }, own.signal))
      } finally {
        controllers.delete(toolCallId)
      }
    },
  })
