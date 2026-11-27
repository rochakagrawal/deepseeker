// Executed by stream-drop.test.js. Reproduces WebKit's mid-stream death and
// prints what the app classifies it as and what the user is shown.
globalThis.__API_ORIGIN__ = 'http://localhost'
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), location: { search: '' } }
globalThis.document = { documentElement: {}, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
const encoder = new TextEncoder()
globalThis.fetch = async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"type":"message_start"}\n\n'))
      setTimeout(() => controller.error(new TypeError('Load failed.')), 5)
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
const { streamMessage } = await import('../webapp/src/services/api/client.ts')
const { describeReply } = await import('../webapp/src/services/chat/describe.ts')
const body = {
  model: 'deepseek-flash',
  max_tokens: 16,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  thinking: { type: 'disabled' },
  tools: [],
}
let caught = null
try {
  for await (const _event of streamMessage('key', body, new AbortController().signal)) {
    // consume
  }
} catch (error) {
  caught = error
}
const notice = describeReply({ status: 'error', error: { kind: caught?.kind, message: caught?.message }, blocks: [] })
console.log(`kind=${caught?.kind ?? 'none'}`)
console.log(`shown=${notice?.text ?? ''}`)
