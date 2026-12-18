import { AlertCircle, CheckCircle2, Loader2Icon, OctagonX } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { type AgentTask, tasksOf, useAgentTasks } from '@/ai/tasks/store'
import { cn } from '@/lib/utils'

import { ChatReasoning } from './chat-reasoning'

const seconds = (task: AgentTask, now: number) => Math.max(0, Math.round(((task.endedAt ?? now) - task.startedAt) / 1000))

function TaskRow({ task, now }: { task: AgentTask; now: number }) {
  const running = task.status === 'running'
  const Icon = running ? Loader2Icon : task.status === 'done' ? CheckCircle2 : task.status === 'stopped' ? OctagonX : AlertCircle
  const label = running ? 'Working' : task.status === 'done' ? 'Done' : task.status === 'stopped' ? 'Stopped' : 'Failed'
  return (
    <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm" data-testid="agent-task" data-status={task.status}>
      <div className="flex items-center gap-2">
        <Icon
          className={cn('size-4 shrink-0', running && 'animate-spin text-muted-foreground', task.status === 'failed' && 'text-destructive')}
        />
        <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {label} · {seconds(task, now)}s
        </span>
      </div>
      {/* Watching only: a task takes no follow-up messages. */}
      <ChatReasoning reasoning={task.reasoning} steps={task.steps} isStreaming={running} toolCount className="mt-1" />
    </div>
  )
}

/** The background agents started in this chat, working. They can be watched but not talked to. */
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
    <div className={cn('space-y-2', className)} aria-label="Agents">
      <p className="text-xs font-medium text-muted-foreground">
        {active ? `${active} ${active === 1 ? 'agent' : 'agents'} working` : 'Agents'}
      </p>
      {tasks.map((task) => (
        <TaskRow key={task.id} task={task} now={now} />
      ))}
    </div>
  )
}
