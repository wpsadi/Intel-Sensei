import { create } from 'zustand'

import type { ChatToolStep } from '@/features/note/db/types'

export interface AgentTask {
  id: string
  /** Where it was started: the chat or widget session it belongs to. */
  scope: string
  title: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  steps: ChatToolStep[]
  reasoning: string
  /** What the agent reported when it finished, or why it failed. */
  result?: string
  startedAt: number
  endedAt?: number
}

interface TaskState {
  tasks: Record<string, AgentTask>
  begin: (task: Pick<AgentTask, 'id' | 'scope' | 'title'>) => void
  patch: (id: string, patch: Partial<AgentTask>) => void
  /** Removes the finished tasks of a scope. */
  clearFinished: (scope: string) => void
}

/** Tasks that agents started in the background, kept so the chat can show them working. Not saved: they belong to the open session. */
export const useAgentTasks = create<TaskState>((set) => ({
  tasks: {},
  begin: (task) =>
    set((s) => ({ tasks: { ...s.tasks, [task.id]: { ...task, status: 'running', steps: [], reasoning: '', startedAt: Date.now() } } })),
  patch: (id, patch) => set((s) => (s.tasks[id] ? { tasks: { ...s.tasks, [id]: { ...s.tasks[id], ...patch } } } : s)),
  clearFinished: (scope) =>
    set((s) => ({ tasks: Object.fromEntries(Object.entries(s.tasks).filter(([, t]) => t.scope !== scope || t.status === 'running')) })),
}))

export const tasksOf = (tasks: Record<string, AgentTask>, scope: string) =>
  Object.values(tasks)
    .filter((t) => t.scope === scope)
    .sort((a, b) => a.startedAt - b.startedAt)
