import { describe, expect, test } from 'bun:test'
import { DEFAULT_EMBEDDING_MODEL, USER_PROVIDER } from '@techspar/core'
import { ApiEmbeddingClient, OpenAiChatDriverFactory, PcmSpeechSegmenter, normalizeEmbeddingApiBase } from '@techspar/providers'

function completion(choices: unknown, usage = { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 }) {
  return { id: 'chatcmpl-test', object: 'chat.completion', created: 0, model: 'test-model', choices, usage }
}

function chatFetch(replies: unknown[], requests: Array<Record<string, unknown>>): typeof globalThis.fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>)
    const reply = replies.length > 1 ? replies.shift() : replies[0]
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
}

describe('chat provider compatibility', () => {
  const config = { api_base: 'https://example.test/v1', api_key: 'key', model: 'test-model', temperature: 0.7, compatibility: 'generic' as const, use_platform: false, source: USER_PROVIDER }
  const valid = completion([{ index: 0, message: { role: 'assistant', content: '[{"id":1,"question":"题目"}]' }, finish_reason: 'stop' }], { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 })

  test('disables thinking for DeepSeek live advice without changing generic providers', async () => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch })
    for (const compatibility of ['deepseek', 'generic'] as const) {
      const chunks: string[] = []
      for await (const chunk of factory.create({ ...config, compatibility }).stream([{ role: 'user', content: '问题' }], new AbortController().signal, { reasoningEffort: 'none', maxTokens: 600 })) chunks.push(chunk)
      expect(chunks.join('')).toBe('回答')
    }
    expect(requests[0]).toMatchObject({ reasoning_effort: 'none', max_tokens: 600, stream: true })
    expect(requests[1]).not.toHaveProperty('reasoning_effort')
    expect(requests[1]).toMatchObject({ temperature: 0.7, max_tokens: 600 })
    expect(requests[1]).not.toHaveProperty('max_completion_tokens')
  })

  test('retries null choices with backoff and preserves the output limit', async () => {
    const requests: Array<Record<string, unknown>> = []
    const delays: number[] = []
    const factory = new OpenAiChatDriverFactory({
      fetch: chatFetch([completion(null), valid], requests),
      retryDelaysMs: [10, 20],
      sleep: async (milliseconds) => { delays.push(milliseconds) },
    })
    const result = await factory.create(config).complete([{ role: 'user', content: 'generate' }], new AbortController().signal, { maxTokens: 4096 })

    expect(result).toEqual({ text: '[{"id":1,"question":"题目"}]', promptTokens: 4, completionTokens: 4, cachedTokens: 0 })
    expect(delays).toEqual([10])
    expect(requests).toHaveLength(2)
    expect(requests.every((request) => request.max_tokens === 4096)).toBeTrue()
  })

  test('raises a readable 502 after repeated null choices', async () => {
    const requests: Array<Record<string, unknown>> = []
    const delays: number[] = []
    const factory = new OpenAiChatDriverFactory({
      fetch: chatFetch([completion(null)], requests),
      retryDelaysMs: [10, 20],
      sleep: async (milliseconds) => { delays.push(milliseconds) },
    })

    await expect(factory.create(config).complete([{ role: 'user', content: 'generate' }], new AbortController().signal)).rejects.toMatchObject({
      status: 502,
      code: 'provider_response_error',
      message: '模型服务连续返回空内容，已自动重试，请稍后再试或更换模型。',
    })
    expect(requests).toHaveLength(3)
    expect(delays).toEqual([10, 20])
  })

  test('sends DeepSeek-only structured parameters only in DeepSeek mode', async () => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: chatFetch([valid], requests), retryDelaysMs: [], sleep: async () => {} })
    await factory.create({ ...config, compatibility: 'deepseek' }).complete(
      [{ role: 'user', content: 'return json' }],
      new AbortController().signal,
      { maxTokens: 4096, jsonMode: true, reasoningEffort: 'low' },
    )
    expect(requests[0]).toMatchObject({
      response_format: { type: 'json_object' },
      reasoning_effort: 'low',
      max_tokens: 4096,
    })

    requests.length = 0
    await factory.create(config).complete(
      [{ role: 'user', content: 'return json' }],
      new AbortController().signal,
      { maxTokens: 4096, jsonMode: true, reasoningEffort: 'low' },
    )
    expect(requests[0]?.response_format).toBeUndefined()
    expect(requests[0]?.reasoning_effort).toBeUndefined()
    expect(requests[0]).toMatchObject({ temperature: 0.7, max_tokens: 4096 })
    expect(requests[0]).not.toHaveProperty('max_completion_tokens')

    requests.length = 0
    await factory.create({ ...config, compatibility: 'deepseek' }).complete(
      [{ role: 'user', content: 'answer normally' }],
      new AbortController().signal,
      { reasoningEffort: 'low' },
    )
    expect(requests[0]?.response_format).toBeUndefined()
    expect(requests[0]?.reasoning_effort).toBeUndefined()
  })

  test.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)('sends the selected %s effort without conflicting GPT parameters', async (effort) => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: chatFetch([valid], requests) })
    await factory.create({ ...config, reasoning_effort: effort }).complete(
      [{ role: 'user', content: 'return json' }], new AbortController().signal,
      { maxTokens: 8192, jsonMode: true, reasoningEffort: 'low', temperature: 0 },
    )
    expect(requests[0]).toMatchObject({ reasoning_effort: effort, max_completion_tokens: 8192 })
    expect(requests[0]).not.toHaveProperty('temperature')
    expect(requests[0]).not.toHaveProperty('max_tokens')
    expect(requests[0]).not.toHaveProperty('response_format')
  })

  test.each(['', 'xhigh'] as const)('uses the saved streaming effort %s and preserves usage reporting', async (effort) => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch })
    let usage: unknown
    const chunks: string[] = []
    for await (const token of factory.create({ ...config, reasoning_effort: effort }).stream(
      [{ role: 'user', content: '问题' }], new AbortController().signal,
      { reasoningEffort: 'none', maxTokens: 8192, onUsage: (value) => { usage = value } },
    )) chunks.push(token)
    expect(chunks.join('')).toBe('回答')
    expect(requests[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } })
    if (effort) {
      expect(requests[0]).toMatchObject({ reasoning_effort: effort, max_completion_tokens: 8192 })
      expect(requests[0]).not.toHaveProperty('temperature')
      expect(requests[0]).not.toHaveProperty('max_tokens')
    } else {
      expect(requests[0]).toMatchObject({ temperature: 0.7, max_tokens: 8192 })
      expect(requests[0]).not.toHaveProperty('reasoning_effort')
      expect(requests[0]).not.toHaveProperty('max_completion_tokens')
    }
    expect(usage).toEqual({ promptTokens: 20, completionTokens: 2, cachedTokens: 0 })
  })

  test.each(['none', 'low', 'high', 'max'] as const)('lets explicit DeepSeek %s effort override scenario defaults without changing its protocol', async (effort) => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: chatFetch([valid], requests) })
    await factory.create({ ...config, compatibility: 'deepseek', reasoning_effort: effort }).complete(
      [{ role: 'user', content: 'return json' }], new AbortController().signal,
      { maxTokens: 4096, jsonMode: true, reasoningEffort: 'low' },
    )
    expect(requests[0]).toMatchObject({ reasoning_effort: effort, max_tokens: 4096, temperature: 0.7, response_format: { type: 'json_object' } })
    expect(requests[0]).not.toHaveProperty('max_completion_tokens')
  })

  test('uses explicit DeepSeek effort for normal completion and streaming', async () => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      requests.push(request)
      return request.stream
        ? new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify(valid), { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch })
    const driver = factory.create({ ...config, compatibility: 'deepseek', reasoning_effort: 'high' })
    await driver.complete([{ role: 'user', content: 'question' }], new AbortController().signal)
    const chunks: string[] = []
    for await (const token of driver.stream([{ role: 'user', content: 'question' }], new AbortController().signal, { reasoningEffort: 'none' })) chunks.push(token)
    expect(chunks.join('')).toBe('回答')
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request).toMatchObject({ reasoning_effort: 'high', temperature: 0.7 })
      expect(request).not.toHaveProperty('response_format')
      expect(request).not.toHaveProperty('max_tokens')
    }
  })

  test.each([false, true])('handles exhausted streaming budgets without losing usage (visible output: %s)', async (hasOutput) => {
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input: string | URL | Request, _init?: RequestInit) => {
      const chunks = [
        { choices: [{ index: 0, delta: hasOutput ? { content: '部分回答' } : {}, finish_reason: 'length' }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 8192 } },
      ]
      return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch })
    let usage: unknown
    const consume = async () => {
      const chunks: string[] = []
      for await (const token of factory.create({ ...config, reasoning_effort: 'high' }).stream(
        [{ role: 'user', content: '问题' }], new AbortController().signal,
        { reasoningEffort: 'none', maxTokens: 600, onUsage: value => { usage = value } },
      )) chunks.push(token)
      return chunks.join('')
    }
    if (hasOutput) expect(await consume()).toBe('部分回答')
    else await expect(consume()).rejects.toMatchObject({ status: 502, code: 'provider_response_error', message: expect.stringContaining('推理强度') })
    expect(usage).toEqual({ promptTokens: 20, completionTokens: 8192, cachedTokens: 0 })
  })

  test('does not silently downgrade a rejected effort', async () => {
    const requests: Array<Record<string, unknown>> = []
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ error: { message: 'Unsupported reasoning_effort: max', type: 'invalid_request_error' } }), { status: 400, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch })
    await expect(factory.create({ ...config, reasoning_effort: 'max' }).complete(
      [{ role: 'user', content: 'question' }], new AbortController().signal,
    )).rejects.toThrow('Unsupported reasoning_effort: max')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.reasoning_effort).toBe('max')
  })
})

describe('embedding provider compatibility', () => {
  test.each([false, true])('preserves float vectors through the real SDK (scalar only: %s)', async (scalarOnly) => {
    const requests: Array<{ input: string | string[]; encoding_format?: string }> = []
    const vector = Array.from({ length: 2560 }, (_, index) => (index % 17 - 8) / 17)
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = await request.json() as { input: string | string[]; encoding_format?: string }
        requests.push(body)
        if (scalarOnly && Array.isArray(body.input)) return Response.json({ error: { message: 'scalar inputs only' } }, { status: 400 })
        const inputs = Array.isArray(body.input) ? body.input : [body.input]
        return Response.json({ data: inputs.map((_, index) => ({ index, embedding: vector })) })
      },
    })
    try {
      const client = new ApiEmbeddingClient({ apiBase: `http://127.0.0.1:${server.port}/v1`, apiKey: 'test', model: 'model' })
      expect(await client.embed(['first', 'second'])).toEqual([vector, vector])
      expect(await client.embed(['third'])).toEqual([vector])
      expect(requests.every(request => request.encoding_format === 'float')).toBeTrue()
    } finally {
      await server.stop(true)
    }
  })

  test('defaults local inference to a Transformers.js ONNX checkpoint', () => {
    expect(DEFAULT_EMBEDDING_MODEL).toBe('Xenova/bge-m3')
  })

  test.each([
    ['https://example.test/v1', 'https://example.test/v1'],
    ['https://example.test/v1/', 'https://example.test/v1'],
    ['https://example.test/v1/embeddings', 'https://example.test/v1'],
    ['https://example.test/v1/EMBEDDINGS/', 'https://example.test/v1'],
  ])('normalizes %s', (input, expected) => expect(normalizeEmbeddingApiBase(input)).toBe(expected))

  test('falls back after a 400 and remembers scalar-only capability', async () => {
    const calls: Array<string | string[]> = []
    const client = {
      embeddings: {
        async create(input: { input: string | string[] }) {
          calls.push(input.input)
          if (Array.isArray(input.input)) throw Object.assign(new Error('bad request'), { status: 400 })
          return { data: [{ index: 0, embedding: [input.input.length] }] }
        },
      },
    }
    const embedding = new ApiEmbeddingClient({ apiBase: 'https://example.test/v1', apiKey: 'key', model: 'model', batchSize: 10 }, client)
    expect(await embedding.embed(['a', 'bb', 'ccc'])).toEqual([[1], [2], [3]])
    expect(await embedding.embed(['dddd', 'eeeee'])).toEqual([[4], [5]])
    expect(calls).toEqual([['a', 'bb', 'ccc'], 'a', 'bb', 'ccc', 'dddd', 'eeeee'])
  })

  test('keeps batch mode enabled when scalar fallback also fails', async () => {
    const calls: Array<string | string[]> = []
    const client = {
      embeddings: {
        async create(input: { input: string | string[] }) {
          calls.push(input.input)
          const texts = Array.isArray(input.input) ? input.input : [input.input]
          if (texts.includes('too-long')) throw Object.assign(new Error('input too long'), { status: 400 })
          return { data: texts.map((text, index) => ({ index, embedding: [text.length] })) }
        },
      },
    }
    const embedding = new ApiEmbeddingClient({ apiBase: '', apiKey: 'key', model: 'model', batchSize: 10 }, client)
    await expect(embedding.embed(['too-long', 'x'])).rejects.toThrow('input too long')
    await expect(embedding.embed(['ok', 'too-long'])).rejects.toThrow('input too long')
    expect(await embedding.embed(['a', 'bb', 'ccc'])).toEqual([[1], [2], [3]])
    expect(calls).toEqual([
      ['too-long', 'x'],
      'too-long',
      ['ok', 'too-long'],
      'ok',
      'too-long',
      ['a', 'bb', 'ccc'],
    ])
  })

  test('does not hide non-400 provider failures', async () => {
    const calls: Array<string | string[]> = []
    const client = {
      embeddings: {
        async create(input: { input: string | string[] }): Promise<{ data: Array<{ index: number; embedding: number[] }> }> {
          calls.push(input.input)
          throw Object.assign(new Error('unavailable'), { status: 503 })
        },
      },
    }
    const embedding = new ApiEmbeddingClient({ apiBase: '', apiKey: 'key', model: 'model' }, client)
    await expect(embedding.embed(['a', 'b'])).rejects.toThrow('unavailable')
    expect(calls).toEqual([['a', 'b']])
  })
})

describe('realtime PCM segmentation', () => {
  test('buffers split 16 kHz frames and emits sustained speech after silence', () => {
    const frameBytes = 960
    const pcm = new Uint8Array(frameBytes * 63)
    const view = new DataView(pcm.buffer)
    for (let frame = 0; frame < 50; frame += 1) {
      for (let offset = frame * frameBytes; offset < (frame + 1) * frameBytes; offset += 2) view.setInt16(offset, 1200, true)
    }
    const segmenter = new PcmSpeechSegmenter()
    expect(segmenter.feed(pcm.slice(0, 123))).toHaveLength(0)
    const segments = segmenter.feed(pcm.slice(123))
    expect(segments).toHaveLength(1)
    expect(segments[0]?.length).toBe(frameBytes * 50)
  })
})
