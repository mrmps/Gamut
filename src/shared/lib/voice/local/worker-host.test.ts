import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installVoiceWorkerLauncher, voiceWorker, type VoiceWorkerLauncher, type WorkerProcess } from './worker-host'
import type { HostToWorker, WorkerModelSpec, WorkerToHost } from './worker-protocol'

/** A worker process the test speaks for: it records what the host posts and says what the test tells it to. */
class FakeWorker implements WorkerProcess {
  readonly posted: HostToWorker[] = []
  killed = false
  private messageListeners: Array<(message: WorkerToHost) => void> = []
  private exitListeners: Array<(code: number | null) => void> = []
  post(message: HostToWorker) { this.posted.push(message) }
  kill() { this.killed = true }
  onMessage(cb: (message: WorkerToHost) => void) { this.messageListeners.push(cb) }
  onExit(cb: (code: number | null) => void) { this.exitListeners.push(cb) }
  say(message: WorkerToHost) { for (const cb of this.messageListeners) cb(message) }
  exit(code: number) { for (const cb of this.exitListeners) cb(code) }
  /** The id of the last request of this kind, once the host has posted it. */
  async idOf(op: HostToWorker['op']): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const found = [...this.posted].reverse().find((message) => message.op === op)
      if (found && 'id' in found) return found.id
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    throw new Error(`The host never posted ${op}`)
  }
}

const model: WorkerModelSpec = { id: 'nemotron-en', family: 'nemotron-streaming', dir: '/models/nemotron-en' }
let started: FakeWorker[] = []
const launcher: VoiceWorkerLauncher = {
  entry: () => ({ file: 'voice-worker.js', execArgv: [] }),
  start: () => {
    const worker = new FakeWorker()
    started.push(worker)
    return worker
  },
}

describe('the voice worker host', () => {
  beforeEach(() => {
    started = []
    installVoiceWorkerLauncher(launcher)
  })
  afterEach(async () => {
    await voiceWorker.stop()
  })

  it('starts one worker on first use and streams speech as it comes', async () => {
    const reader = voiceWorker.synthesize(model, { speakerId: 0 }, 'Hello', 1, undefined).getReader()
    const worker = started[0]
    const id = await worker.idOf('tts.start')
    worker.say({ ev: 'tts.audio', id, pcm: new Uint8Array([1, 2]) })
    worker.say({ ev: 'tts.audio', id, pcm: new Uint8Array([3, 4]) })
    worker.say({ ev: 'done', id })
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]))
    expect((await reader.read()).value).toEqual(new Uint8Array([3, 4]))
    expect((await reader.read()).done).toBe(true)

    const transcript = voiceWorker.transcribe(model, new Float32Array(16), 16_000)
    worker.say({ ev: 'done', id: await worker.idOf('transcribe'), text: 'hello' })
    expect(await transcript).toBe('hello')
    expect(started).toHaveLength(1)
  })

  it('fails what was in flight when the worker dies, and starts a new one for the next request', async () => {
    const transcript = voiceWorker.transcribe(model, new Float32Array(16), 16_000)
    await started[0].idOf('transcribe')
    started[0].exit(1)
    await expect(transcript).rejects.toThrow('The voice engine stopped unexpectedly')

    const next = voiceWorker.transcribe(model, new Float32Array(16), 16_000)
    expect(started).toHaveLength(2)
    started[1].say({ ev: 'done', id: await started[1].idOf('transcribe'), text: 'again' })
    expect(await next).toBe('again')
  })

  it('opens a dictation session, relays its events in order, and closes it after the trailing finals', async () => {
    const events: string[] = []
    const opening = voiceWorker.openStt(model, 'en', (type, text) => events.push(`${type}:${text}`), () => {})
    const worker = started[0]
    const id = await worker.idOf('stt.open')
    worker.say({ ev: 'done', id: `${id}:open` })
    const session = await opening

    session.audio(new Uint8Array(4))
    worker.say({ ev: 'stt', id, type: 'speech_started', text: '' })
    worker.say({ ev: 'stt', id, type: 'final', text: 'hello there' })
    const closing = session.close(true)
    await worker.idOf('stt.close')
    worker.say({ ev: 'stt', id, type: 'finalized', text: '' })
    worker.say({ ev: 'done', id })
    await closing

    expect(events).toEqual(['speech_started:', 'final:hello there', 'finalized:'])
    expect(worker.posted.map((message) => message.op)).toEqual(['stt.open', 'stt.audio', 'stt.close'])
  })

  it('reports a session that could not open', async () => {
    const opening = voiceWorker.openStt(model, undefined, () => {}, () => {})
    const id = await started[0].idOf('stt.open')
    started[0].say({ ev: 'error', id, message: 'Model file missing: tokens.txt' })
    await expect(opening).rejects.toThrow('Model file missing')
  })

  it('stops the worker, failing anyone still waiting', async () => {
    const transcript = voiceWorker.transcribe(model, new Float32Array(16), 16_000)
    await started[0].idOf('transcribe')
    await voiceWorker.stop()
    await expect(transcript).rejects.toThrow('The voice engine was stopped')
    expect(started[0].killed).toBe(true)
  })
})
