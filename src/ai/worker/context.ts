import { type LanguageModel, type LanguageModelUsage, type ModelMessage, generateText } from 'ai'

/*
 * Keeping a long run inside the context window, in the order Claude Code does it: first drop the bulk of old tool output
 * (cheap, loses little), and only when that is not enough, summarise the older conversation with a structured summary.
 * If summarising itself fails, fall back to dropping the oldest messages so the run goes on instead of dying.
 */

/** What replaces the output of an old tool call. The call itself stays, so the model still knows what it did. */
export const CLEARED_RESULT = '[Old tool result content cleared]'

/** The newest tool results are kept whole: the model is most likely still working from them. */
export const KEEP_RECENT_RESULTS = 5

/** Small results are cheap and often carry ids the model needs later, so only bulky ones are cleared. */
export const CLEARABLE_MIN_CHARS = 1_000

/** Tools whose output is the model's own bookkeeping, never cleared. */
const KEEP_ALWAYS = new Set(['memory', 'request_tools', 'createTodoList', 'seeTodoList', 'updateTodoList', 'deleteTodoList'])

type Part = { type?: string; toolName?: string; output?: unknown; [key: string]: unknown }

const size = (output: unknown) => {
  try {
    return JSON.stringify(output)?.length ?? 0
  } catch {
    return 0
  }
}

/**
 * Replaces the output of all but the newest tool results with a short marker. Returns the same array when nothing was
 * big enough to clear, so a caller can tell nothing changed.
 */
export function clearOldToolResults(messages: ModelMessage[], keepRecent = KEEP_RECENT_RESULTS): ModelMessage[] {
  const results: { message: number; part: number }[] = []
  messages.forEach((message, m) => {
    if (message.role !== 'tool' || !Array.isArray(message.content)) return
    ;(message.content as Part[]).forEach((part, p) => {
      if (part.type === 'tool-result') results.push({ message: m, part: p })
    })
  })
  const old = results.slice(0, Math.max(0, results.length - Math.max(1, keepRecent)))
  const clear = new Map<number, Set<number>>()
  for (const { message, part } of old) {
    const target = (messages[message].content as Part[])[part]
    if (KEEP_ALWAYS.has(target.toolName ?? '') || size(target.output) < CLEARABLE_MIN_CHARS) continue
    if (!clear.has(message)) clear.set(message, new Set())
    clear.get(message)!.add(part)
  }
  if (!clear.size) return messages
  return messages.map((message, m) =>
    clear.has(m)
      ? ({
          ...message,
          content: (message.content as Part[]).map((part, p) =>
            clear.get(m)!.has(p) ? { ...part, output: { type: 'text', value: CLEARED_RESULT } } : part,
          ),
        } as ModelMessage)
      : message,
  )
}

/**
 * Index where the kept tail of a conversation starts when everything before it is summarised or dropped. The tail never
 * starts on a tool result (it would lose its call), and always leaves something to summarise.
 */
export function cutPoint(messages: ModelMessage[], keepTail: number) {
  let cut = Math.max(1, messages.length - keepTail)
  while (cut < messages.length && messages[cut].role === 'tool') cut++
  if (cut >= messages.length - 1) cut = Math.max(1, messages.length - 2)
  while (cut > 0 && messages[cut].role === 'tool') cut--
  return cut
}

/** The system prompt of the summarising call. It drafts in <analysis>, which is thrown away, then writes the <summary>. */
export const COMPACT_SYSTEM = `You write the memory that lets an AI agent carry on a task after its older messages are removed to fit the context window. Reply with plain text only and call no tools: everything you need is in the conversation you are given.

First think inside <analysis> tags: go through the conversation in order and note each request the user made, what the agent did about it, every id, name or path that was created, read or changed, each error and how it was fixed, and anything the user corrected or told the agent to do differently. Then write the memory inside <summary> tags with these sections:

1. Request and intent: what the user asked for, in their own words where it matters, including later changes of mind.
2. User messages: every message the user wrote (not tool output), shortened but faithful, in order. These show how their wishes changed.
3. Work done: what was made or changed, with the ids, names and paths involved and what each is, and what was checked.
4. Errors and fixes: what went wrong, why, and what fixed it. Keep the lessons so they are not repeated.
5. State of things: the to-do list, open problems, constraints and decisions that still apply.
6. Pending: what the user asked for that is not done yet.
7. Current work: exactly what was being done when the history ended, with the key details.
8. Next step: only the step that follows directly from the user's latest request, quoting the latest messages so the meaning cannot drift. If the last task is finished, say so and give no next step.

Be complete about facts the agent will need and brief about everything else. Do not invent anything.`

/** The summary as it enters the history: the scratchpad removed and the <summary> tags unwrapped. */
export function formatSummary(raw: string) {
  const text = raw.replace(/<analysis>[\s\S]*?<\/analysis>/i, '')
  const inside = text.match(/<summary>([\s\S]*?)<\/summary>/i)
  return (inside ? inside[1] : text).replace(/\n{3,}/g, '\n\n').trim()
}

/** The message that carries a summary: it says what it is and tells the model to carry on without ceremony. */
export const summaryMessage = (summary: string): ModelMessage => ({
  role: 'user',
  content: `This conversation continues from earlier work whose older messages were compacted to fit the context window. What follows is a summary of that part.\n\n${summary}\n\nCarry on from where the work left off, without asking the user anything they have already answered. Do not acknowledge this summary, recap it, or say you are continuing: pick up the last task as if there had been no break. The newest messages after this one are verbatim.`,
})

/** Used when summarising fails: the oldest messages are dropped and the model is told so, instead of the run ending. */
export const droppedMessage = (count: number): ModelMessage => ({
  role: 'user',
  content: `The ${count} oldest messages of this conversation were dropped to fit the context window and could not be summarised. If you need something from them, ask the user or look it up again with your tools. The newest messages after this one are verbatim.`,
})

/** Rough tokens of a message list: text at ~4 characters a token, each image or file at a flat cost. */
export function estimateTokens(messages: ModelMessage[]) {
  let chars = 0,
    files = 0
  const walk = (v: unknown) => {
    if (typeof v === 'string') chars += v.length
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (o.type === 'file' || o.type === 'image' || o.type === 'image-data' || o.type === 'file-data') return void files++
      Object.values(o).forEach(walk)
    }
  }
  walk(messages)
  return Math.ceil(chars / 4) + files * 1500
}

/** A message as plain text for the summariser: files left out, long tool output cut. */
function asTranscript(m: ModelMessage) {
  const parts =
    typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as { type: string; [k: string]: unknown }[])
  const lines = parts.map((p) => {
    if (p.type === 'text' || p.type === 'reasoning') return String(p.text ?? '')
    if (p.type === 'tool-call') return `[called ${p.toolName} ${JSON.stringify(p.input).slice(0, 600)}]`
    if (p.type === 'tool-result') return `[${p.toolName} returned ${JSON.stringify(p.output).slice(0, 800)}]`
    return `[${p.type}]`
  })
  return `${m.role.toUpperCase()}: ${lines.join('\n')}`
}

/** How many of the newest messages are kept word for word when the older ones are summarised. */
const KEEP_TAIL = 6

async function summarise(
  model: LanguageModel,
  messages: ModelMessage[],
  signal: AbortSignal | undefined,
  onSpend?: (usage: LanguageModelUsage) => void,
) {
  const cut = cutPoint(messages, KEEP_TAIL)
  const older = messages.slice(0, cut)
  if (!older.length) return messages
  try {
    const { text, usage } = await generateText({
      model,
      abortSignal: signal,
      system: COMPACT_SYSTEM,
      prompt: older.map(asTranscript).join('\n\n').slice(-400_000),
    })
    onSpend?.(usage)
    const summary = formatSummary(text)
    if (summary) return [summaryMessage(summary), ...messages.slice(cut)]
  } catch (error) {
    if (signal?.aborted) throw error
    // The summary could not be made (the call failed, or was too long itself): carry on with the newest messages.
  }
  return [droppedMessage(older.length), ...messages.slice(cut)]
}

/**
 * The history of one agent run, kept inside the context window. Call `prepare` from `prepareStep` with the SDK's messages:
 * it adds steering messages, clears old tool output from 60% of the limit and summarises from 80%, and remembers the
 * result, because the SDK starts every step again from the original messages. `latest` is the history to hand back
 * when the run ends. With no limit only steering is applied.
 */
export function createContextManager(options: {
  model: LanguageModel
  limit?: number
  signal?: AbortSignal
  /** The summarising call's token use, so it is billed like any other. */
  onSpend?: (usage: LanguageModelUsage) => void
  onCompacted?: (beforeTokens: number, afterTokens: number) => void
}) {
  let changed: { covered: number; messages: ModelMessage[] } | null = null
  let latest: ModelMessage[] | null = null
  return {
    /** The history as changed so far, up to (not including) the last step's own output; null when it never changed. */
    get latest() {
      return latest
    },
    async prepare(
      { messages: stepMessages, steps }: { messages: ModelMessage[]; steps: { usage?: { inputTokens?: number; outputTokens?: number } }[] },
      steering: ModelMessage[] = [],
    ): Promise<ModelMessage[]> {
      let messages = changed ? [...changed.messages, ...stepMessages.slice(changed.covered)] : stepMessages
      const remember = (next: ModelMessage[]) => {
        messages = next
        changed = { covered: stepMessages.length, messages: next }
      }
      if (steering.length) remember([...messages, ...steering])
      const { limit } = options
      if (limit) {
        const last = steps.at(-1)?.usage
        let used = Math.max(last ? (last.inputTokens ?? 0) + (last.outputTokens ?? 0) : 0, estimateTokens(messages))
        if (used >= limit * 0.6) {
          const cleared = clearOldToolResults(messages, KEEP_RECENT_RESULTS)
          if (cleared !== messages) {
            remember(cleared)
            used = estimateTokens(cleared)
          }
        }
        if (used >= limit * 0.8) {
          const before = used
          remember(await summarise(options.model, messages, options.signal, options.onSpend))
          options.onCompacted?.(before, estimateTokens(messages))
        }
      }
      if (changed) latest = messages
      return messages
    },
  }
}

/** Said to the model when its reply was cut off by the output limit, so it carries on instead of stopping mid-sentence. */
export const LENGTH_RECOVERY =
  'Your last reply hit the output length limit and was cut off. Resume directly where it stopped, with no apology and no recap, and break the remaining work into smaller pieces.'

/** How many times one reply may be continued after a cut-off. */
export const MAX_LENGTH_RECOVERIES = 3
