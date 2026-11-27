// Executed by resume-cursor.test.js. Two halves of the same promise:
//
// 1. The client remembers the last frame it rendered and asks the server to
//    continue *after* it, appending to the block it was already writing.
// 2. The bridge keeps block indices stable across a resume, so "index 1" is
//    still the same text block after the phone comes back.
globalThis.__API_ORIGIN__ = 'http://localhost'
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.window = {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  location: { search: '' },
}
globalThis.document = {
  documentElement: {},
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
}

const { streamMessage } = await import('../webapp/src/services/api/client.ts')
const { applyEvent } = await import('../webapp/src/services/chat/reply.ts')
const { translateStream } = await import('../src/anthropic.js')

const encoder = new TextEncoder()

// ---------- 1. client resumes after its cursor ----------
const requested = []

const frame = (id, event, data) =>
  `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`

globalThis.fetch = async (_url, init) => {
  const payload = JSON.parse(init.body)
  requested.push(payload.resume_from ?? 0)
  const first = requested.length === 1
  const text = first
    ? [
        frame(0, 'message_start', { type: 'message_start', message: { id: 'r', usage: {} } }),
        frame(1, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '', citations: [] },
        }),
        frame(2, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hello ' },
        }),
      ]
    : [
        // Exactly what the bridge sends after skipping the cursor: a delta for
        // the *same* block index, with no content_block_start in front of it.
        frame(3, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'world' },
        }),
        frame(4, 'content_block_stop', { type: 'content_block_stop', index: 0 }),
        frame(5, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
        }),
        frame(6, 'message_stop', { type: 'message_stop' }),
      ]
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of text) controller.enqueue(encoder.encode(chunk))
      if (first) {
        // The phone left: WebKit kills the connection mid-answer.
        setTimeout(() => controller.error(new TypeError('Load failed.')), 5)
      } else {
        controller.close()
      }
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

const request = {
  model: 'deepseek-flash',
  max_tokens: 64,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  thinking: { type: 'disabled' },
  tools: [],
  request_id: 'turn-1',
}

let reply = {
  id: 'r',
  role: 'assistant',
  createdAt: 1,
  model: 'deepseek-flash',
  prefix: true,
  status: 'pending',
  blocks: [],
}

const run = async () => {
  const resuming = typeof reply.cursor === 'number' && reply.cursor > 0
  const blockIndexes = new Map()
  if (resuming && reply.cursorBlocks) {
    for (const [index, position] of Object.entries(reply.cursorBlocks)) {
      blockIndexes.set(Number(index), position)
    }
  }
  let pending = null
  try {
    for await (const event of streamMessage(
      'key',
      { ...request, ...(resuming ? { resume_from: reply.cursor } : {}) },
      new AbortController().signal,
      undefined,
      (id) => {
        pending = id
      }
    )) {
      if (resuming && event.type === 'content_block_delta' && !blockIndexes.has(event.index)) {
        const last = reply.blocks.length - 1
        const block = reply.blocks[last]
        const wantsThinking =
          event.delta.type === 'thinking_delta' || event.delta.type === 'signature_delta'
        if (block && block.type === (wantsThinking ? 'thinking' : 'text')) {
          blockIndexes.set(event.index, last)
        }
      }
      reply = applyEvent(reply, event, 2, blockIndexes)
      if (pending !== null) {
        const applied = pending
        pending = null
        // Only advance the cursor for a frame that was actually merged in.
        reply = {
          ...reply,
          cursor: applied,
          cursorBlocks: Object.fromEntries(blockIndexes),
        }
      }
    }
  } catch (error) {
    console.log(`first-run-error=${error?.kind ?? 'none'}`)
  }
}

await run()
const afterFirst = reply.blocks.map((block) => block.text ?? '').join('')
const cursor = reply.cursor
await run()

console.log(`requested=${JSON.stringify(requested)}`)
console.log(`cursor-after-first=${cursor}`)
console.log(`text-after-first=${JSON.stringify(afterFirst)}`)
console.log(`text-final=${JSON.stringify(reply.blocks.map((b) => b.text ?? '').join(''))}`)
console.log(`blocks-final=${reply.blocks.length}`)

// ---------- 2. the bridge keeps block indices stable across a resume ----------
const engineFrames = [
  // A thinking block at index 0, then text at index 1: the exact shape that
  // breaks if a resume restarts the translator's counter at 0.
  'id: 0\ndata: {"type":"started"}\n\n',
  'id: 1\ndata: {"type":"reasoning","text":"thinking..."}\n\n',
  'id: 2\ndata: {"type":"delta","text":"Hello "}\n\n',
  'id: 3\ndata: {"type":"delta","text":"world"}\n\n',
  'id: 4\ndata: {"type":"done","conversation":{"messages":[]}}\n\n',
].join('')

const readAll = async (stream) => {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out += decoder.decode(value, { stream: true })
  }
  return out
}

const resumed = await readAll(
  translateStream(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(engineFrames))
        controller.close()
      },
    }),
    'turn-1',
    2
  )
)
const full = await readAll(
  translateStream(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(engineFrames))
        controller.close()
      },
    }),
    'turn-1',
    0
  )
)

console.log(`bridge-resumed=${JSON.stringify(resumed)}`)
console.log(`resumed-has-hello=${resumed.includes('"text":"Hello "')}`)
console.log(`resumed-no-start=${!/content_block_start/.test(resumed)}`)
console.log(`resumed-first-delta-index=${(resumed.match(/"index":(\d+),"delta"/) ?? [])[1]}`)
console.log(`bridge-full-has-start=${/content_block_start/.test(full)}`)
console.log(`bridge-full-text=${JSON.stringify(full.match(/"type":"text_delta","text":"[^"]*"/g) ?? [])}`)
