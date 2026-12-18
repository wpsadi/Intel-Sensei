import { describe, expect, it } from 'vitest'

import { SENSEI_SYSTEM_PROMPT } from '@/ai/inference/chat'
import { OPERATING_RULES } from '@/ai/operating-rules'
import { GENERAL_INSTRUCTIONS } from '@/ai/tools/general'

describe('operating rules', () => {
  it('cover looking first, failing well, acting with care and reporting faithfully', () => {
    for (const heading of ['Understand first', 'When something fails', 'Act with care', 'Finish properly', 'Talk to the user'])
      expect(OPERATING_RULES).toContain(heading)
  })

  it('reach Ask Sensei and every agent that has the general tools', () => {
    expect(SENSEI_SYSTEM_PROMPT).toContain(OPERATING_RULES)
    expect(GENERAL_INSTRUCTIONS).toContain(OPERATING_RULES)
  })
})
