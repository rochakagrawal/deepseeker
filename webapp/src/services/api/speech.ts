import { ApiError, API_ORIGIN, request } from './client.js'

/**
 * 语音接口（与旧版 PWA 同一协议）：
 * - ASR：POST /v1/transcribe，裸音频（audio/wav 等）作为请求体，
 *   `x-audio-language` 头带用户选择的语言；Worker 端 Groq Whisper 优先，
 *   印地语等印度语言走 Sarvam，未选语言时按文字自动回退。
 * - TTS：POST /v1/tools/tts，返回音频字节流（产出首帧后即返回 200）。
 * 鉴权都用 Authorization: Bearer。
 */
export type TtsVoice = 'stella' | 'tide'

/** TTS 输出的裸 PCM 参数：24kHz、单声道、16-bit 小端 */
export const TTS_SAMPLE_RATE = 24000

/** 旧版共享的语言偏好键：两个应用读同一份选择 */
export const voiceLanguage = (): string => {
  try {
    return localStorage.getItem('ds.voiceLang') || ''
  } catch {
    return ''
  }
}

/** 语音识别：audio 为录音 Blob（本应用产 16kHz 单声道 WAV），大小不超过 25 MB */
export const transcribe = async (
  apiKey: string,
  audio: Blob,
  signal?: AbortSignal
): Promise<string> => {
  const language = voiceLanguage()
  const response = await request(`${API_ORIGIN}/v1/transcribe`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': audio.type || 'audio/wav',
      ...(language ? { 'x-audio-language': language } : {}),
    },
    body: audio,
    signal,
  })
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('text' in body) ||
    typeof body.text !== 'string'
  ) {
    throw new ApiError('protocol', raw)
  }
  return body.text
}

/** 语音合成：返回裸 PCM 字节流；服务端默认过滤代码块、表格、引用标记与长公式 */
export const synthesize = async (
  apiKey: string,
  text: string,
  voice: TtsVoice,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const response = await request(`${API_ORIGIN}/v1/tools/tts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice_id: voice, format: 'pcm', filter_markdown: true }),
    signal,
  })
  if (!response.body) {
    throw new ApiError('protocol', await response.text())
  }
  return response.body
}
