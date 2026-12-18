/**
 * One tool result may not fill the context window. Past this size the model gets the start of the result and is told
 * to ask for a narrower part, which is what makes it page, filter or search instead of reading everything again.
 */
export const MAX_TOOL_RESULT_CHARS = 50_000

export function capToolResult(value: unknown): unknown {
  let text: string | undefined
  if (typeof value === 'string') text = value
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      return value
    }
  }
  if (text === undefined || text.length <= MAX_TOOL_RESULT_CHARS) return value
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n[Result cut off: it was ${text.length.toLocaleString('en-US')} characters and only the first ${MAX_TOOL_RESULT_CHARS.toLocaleString('en-US')} are shown. Ask for a narrower part (a page or offset, a filter, a search) instead of everything.]`
}
