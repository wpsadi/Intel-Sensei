// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ChatReasoning } from './chat-reasoning'

describe('ChatReasoning', () => {
  it('shows thoughts and tool calls in the order they happened, without tool output', () => {
    const reasoning = 'first thought second thought'
    const { container } = render(
      <ChatReasoning
        reasoning={reasoning}
        steps={[{ id: 'a', name: 'read_note', label: 'Read note', status: 'done', detail: 'Roadmap', at: 'first thought'.length }]}
        isStreaming={false}
        defaultOpen
      />,
    )
    expect(screen.getByText('Read note')).toBeTruthy()
    const text = container.textContent ?? ''
    expect(text.indexOf('first thought')).toBeLessThan(text.indexOf('Read note'))
    expect(text.indexOf('Read note')).toBeLessThan(text.indexOf('second thought'))
  })
})
