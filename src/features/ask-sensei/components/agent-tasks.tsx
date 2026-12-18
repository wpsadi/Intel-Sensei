import { AlertCircle, BotIcon, CheckIcon, ChevronDownIcon, Loader2Icon, SquareIcon, WrenchIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { type AgentTask, tasksOf, useAgentTasks } from '@/ai/tasks/store'
import { stopTask } from '@/ai/tasks/tool'
import { cn } from '@/lib/utils'

import { Markdown } from './markdown'

const elapsed = (task: AgentTask, now: number) => {
  const total = Math.max(0, Math.round(((task.endedAt ?? now) - task.startedAt) / 1000))
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`
}

/** The last line of the agent's thinking, so a card says what it is up to even between tool calls. */
const lastThought = (reasoning: string) => {
  const lines = reasoning
    .split('\n')
    .map((line) => line.replace(/[*_`#>]/g, '').trim())
    .filter(Boolean)
  return lines.at(-1)
}

const STATUS = {
  running: { label: 'Working', tone: 'text-primary', ring: 'border-primary/40' },
  done: { label: 'Done', tone: 'text-emerald-600 dark:text-emerald-400', ring: 'border-border' },
  failed: { label: 'Failed', tone: 'text-destructive', ring: 'border-destructive/40' },
  stopped: { label: 'Stopped', tone: 'text-muted-foreground', ring: 'border-border' },
} as const

function AgentCard({ task, now }: { task: AgentTask; now: number }) {
  const running = task.status === 'running'
  const [open, setOpen] = useState(false)
  const status = STATUS[task.status]
  const current = [...task.steps].reverse().find((step) => step.status === 'running') ?? task.steps.at(-1)
  // What it is doing right now: the call in flight, else its latest thought.
  const activity = running
    ? current?.status === 'running'
      ? `${current.label}${current.detail ? ` · ${current.detail}` : ''}`
      : (lastThought(task.reasoning) ?? 'Thinking…')
    : task.status === 'done'
      ? `${task.steps.length} ${task.steps.length === 1 ? 'step' : 'steps'}`
      : task.result
  const StatusIcon = running ? Loader2Icon : task.status === 'done' ? CheckIcon : AlertCircle
  return (
    <div
      data-testid="agent-task"
      data-status={task.status}
      className={cn('overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-colors', status.ring)}
    >
      <div className="flex items-center gap-3 px-3 py-2.5">
        <span className={cn('relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted', status.tone)}>
          <BotIcon className="size-4" />
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border bg-background">
            <StatusIcon className={cn('size-2.5', running && 'animate-spin')} />
          </span>
        </span>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="min-w-0 flex-1 cursor-pointer text-left"
        >
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{task.title}</span>
            <span className={cn('shrink-0 text-xs', status.tone)}>
              {status.label} · {elapsed(task, now)}
            </span>
          </span>
          <span className="block truncate text-xs text-muted-foreground">{activity}</span>
        </button>
        {running && (
          <button
            type="button"
            aria-label={`Stop ${task.title}`}
            onClick={() => stopTask(task.id)}
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <SquareIcon className="size-3.5 fill-current" />
          </button>
        )}
        <ChevronDownIcon className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </div>
      {running && <div className="h-0.5 w-full animate-pulse bg-primary/50" />}
      {open && (
        <div className="space-y-3 border-t bg-muted/20 px-3 py-3 text-xs">
          {task.steps.length === 0 && <p className="text-muted-foreground">{lastThought(task.reasoning) ?? 'Starting…'}</p>}
          <ol className="space-y-1.5">
            {task.steps.map((step) => (
              <li key={step.id} className="flex items-start gap-2">
                {step.status === 'running' ? (
                  <Loader2Icon className="mt-0.5 size-3 shrink-0 animate-spin text-primary" />
                ) : step.status === 'failed' ? (
                  <AlertCircle className="mt-0.5 size-3 shrink-0 text-destructive" />
                ) : (
                  <WrenchIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0">
                  <span className="font-medium">{step.label}</span>
                  {step.detail && <span className="break-words text-muted-foreground"> · {step.detail}</span>}
                </span>
              </li>
            ))}
          </ol>
          {task.status === 'done' && task.result && (
            <div className="max-h-64 overflow-auto rounded-lg border bg-background p-2.5 text-sm">
              <Markdown>{task.result}</Markdown>
            </div>
          )}
          {(task.status === 'failed' || task.status === 'stopped') && task.result && <p className="text-muted-foreground">{task.result}</p>}
        </div>
      )}
    </div>
  )
}

/** The background agents started in this chat, each as a card. They can be watched and stopped, not talked to. */
export function AgentTasks({ scope, className }: { scope: string; className?: string }) {
  const all = useAgentTasks((s) => s.tasks)
  const tasks = useMemo(() => tasksOf(all, scope), [all, scope])
  const running = tasks.some((t) => t.status === 'running')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  if (!tasks.length) return null
  const active = tasks.filter((t) => t.status === 'running').length
  return (
    <section className={cn('space-y-2', className)} aria-label="Agents">
      <p className="px-1 text-xs font-medium text-muted-foreground">
        {active
          ? `${active} ${active === 1 ? 'agent' : 'agents'} working`
          : `${tasks.length} ${tasks.length === 1 ? 'agent' : 'agents'} finished`}
      </p>
      {tasks.map((task) => (
        <AgentCard key={task.id} task={task} now={now} />
      ))}
    </section>
  )
}
