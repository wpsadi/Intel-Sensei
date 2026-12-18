import { describe, expect, it } from 'vitest'

import { MAX_TOOL_RESULT_CHARS, capToolResult } from './tool-result'

describe('capToolResult', () => {
  it('leaves small results alone, whatever their shape', () => {
    const small = { ok: true, items: [1, 2, 3] }
    expect(capToolResult(small)).toBe(small)
    expect(capToolResult('short')).toBe('short')
    expect(capToolResult(undefined)).toBeUndefined()
  })

  it('cuts a huge result and tells the model how to ask for less', () => {
    const cut = capToolResult('x'.repeat(MAX_TOOL_RESULT_CHARS + 10)) as string
    expect(cut.startsWith('x'.repeat(100))).toBe(true)
    expect(cut).toContain('Result cut off')
    expect(cut.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 400)
    expect(capToolResult({ rows: 'y'.repeat(MAX_TOOL_RESULT_CHARS) })).toContain('narrower')
  })
})
