// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useAgentTasks } from '@/ai/tasks/store'

import { AgentTasks } from './agent-tasks'

describe('AgentTasks', () => {
  beforeEach(() => useAgentTasks.setState({ tasks: {} }))
  afterEach(cleanup)

  it('shows nothing without tasks', () => {
    const { container } = render(<AgentTasks scope="chat" />)
    expect(container.textContent).toBe('')
  })

  it('lists the running and finished agents of its chat only', () => {
    const { begin, patch } = useAgentTasks.getState()
    begin({ id: '1', scope: 'chat', title: 'Compare phones' })
    begin({ id: '2', scope: 'chat', title: 'Find flights' })
    begin({ id: '3', scope: 'other', title: 'Not mine' })
    patch('2', { status: 'done' })
    render(<AgentTasks scope="chat" />)
    expect(screen.getByText('Compare phones')).toBeTruthy()
    expect(screen.getByText('Find flights')).toBeTruthy()
    expect(screen.queryByText('Not mine')).toBeNull()
    expect(screen.getByText('1 agent working')).toBeTruthy()
    expect(screen.getAllByTestId('agent-task').map((el) => el.dataset.status)).toEqual(['running', 'done'])
  })
})
