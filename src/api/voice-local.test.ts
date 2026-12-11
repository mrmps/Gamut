// @libsql-must-pass
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSettings, mutateSettings } from '@shared/lib/config/settings'
import { createTestDatabase, type TestDatabase } from '@shared/lib/db/testing/create-test-database'
import { findLocalVoiceModel } from '@shared/lib/voice/local/catalog'
import { markLocalModelInstalled, modelInstallDir } from '@shared/lib/voice/local/model-store'
import { consumeLocalSttToken } from '@shared/lib/voice/local/stt-token'
import app from './index'

let handle: TestDatabase
let testDb: TestDatabase['db']
vi.mock('@shared/lib/db', () => ({ get db() { return testDb } }))

/** What a finished download leaves: the model's folder and its marker. */
async function install(id: string) {
  const model = findLocalVoiceModel(id)!
  await fs.promises.mkdir(modelInstallDir(model), { recursive: true })
  await markLocalModelInstalled(model)
}

const json = async (response: Response | Promise<Response>) => (await response).json()
const put = (url: string) => app.request(url, { method: 'PUT' })

/** The Local provider through the real app: what it is ready for, its dictation token, its model choice. */
describe('Local voice', () => {
  let dataDir: string
  beforeEach(async () => {
    handle = await createTestDatabase()
    testDb = handle.db
    dataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'local-voice-'))
    vi.stubEnv('SUPERAGENT_DATA_DIR', dataDir)
    await mutateSettings((settings) => { settings.voice = { routing: { stt: 'local', tts: 'local', conversation: 'chained' } } })
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await handle.close()
    await fs.promises.rm(dataDir, { recursive: true, force: true })
  })

  it('is ready for each role once a model for it is downloaded', async () => {
    expect(await json(app.request('/api/voice/configured'))).toMatchObject({
      capabilities: { stt: false, tts: false, conversation: null }, configured: false,
    })

    await install('nemotron-en')
    expect(await json(app.request('/api/voice/configured'))).toMatchObject({
      capabilities: { stt: true, tts: false, conversation: null }, sttProvider: 'local', sttProtocol: 'local', voices: [],
    })

    await install('pocket-tts')
    expect(await json(app.request('/api/voice/configured'))).toMatchObject({
      capabilities: { stt: true, tts: true, conversation: 'chained' },
      voices: [{ id: 'pocket-tts:bria' }, { id: 'pocket-tts:loona' }],
      defaultVoice: 'pocket-tts:bria',
    })
    expect(await json(app.request('/api/voice/tts-session'))).toMatchObject({ provider: 'local', voice: 'pocket-tts:bria', connection: { transport: 'http' } })
  })

  it('keeps clients that predate capabilities off a socket they cannot open', async () => {
    await install('nemotron-en')
    await install('pocket-tts')
    for (const route of ['/api/voice/configured', '/api/stt/configured']) {
      expect(await json(app.request(route))).toMatchObject({ configured: false, conversationEngine: null })
    }
    // Their settings screen knows only the legacy providers.
    const { voice } = await json(app.request('/api/settings'))
    expect(voice.routing).toMatchObject({ stt: 'local' })
    expect(voice.sttProvider).toBeUndefined()
  })

  it('mints a one-time dictation token that names the picked model', async () => {
    expect((await app.request('/api/voice/token')).ok).toBe(false)

    await install('nemotron-en')
    const first = await json(app.request('/api/voice/token'))
    expect(first).toMatchObject({ provider: 'local', protocol: 'local', token: expect.any(String) })
    expect(await consumeLocalSttToken(first.token)).toEqual({ model: 'nemotron-en' })
    expect(await consumeLocalSttToken(first.token)).toBeNull()

    await install('nemotron-multilingual')
    expect((await put('/api/voice/local/models/nemotron-multilingual/dictation')).status).toBe(200)
    const second = await json(app.request('/api/voice/token'))
    expect(await consumeLocalSttToken(second.token)).toEqual({ model: 'nemotron-multilingual' })
  })

  it('picks the dictation model on the Local connection, leaving the routing alone', async () => {
    await install('nemotron-en')
    await install('pocket-tts')
    expect(await json(app.request('/api/voice/local/models'))).toMatchObject({ supported: true, selectedSttModel: 'nemotron-en', downloads: [] })

    expect((await put('/api/voice/local/models/unknown/dictation')).status).toBe(404)
    expect((await put('/api/voice/local/models/pocket-tts/dictation')).status).toBe(400)
    expect((await put('/api/voice/local/models/nemotron-multilingual/dictation')).status).toBe(400)

    await install('nemotron-multilingual')
    expect(await json(put('/api/voice/local/models/nemotron-multilingual/dictation'))).toEqual({ selectedSttModel: 'nemotron-multilingual' })
    const { voice } = await getSettings()
    expect(voice?.routing).toEqual({ stt: 'local', tts: 'local', conversation: 'chained' })
    expect(voice?.connections?.local).toEqual({ sttModel: 'nemotron-multilingual' })

    // A later routing edit keeps it.
    expect((await app.request('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice: { routing: { tts: null } } }),
    })).status).toBe(200)
    expect((await getSettings()).voice?.connections?.local).toEqual({ sttModel: 'nemotron-multilingual' })
    expect(await json(app.request('/api/voice/local/models'))).toMatchObject({ selectedSttModel: 'nemotron-multilingual' })

    // Deleting it falls back to the first downloaded model.
    expect((await app.request('/api/voice/local/models/nemotron-multilingual', { method: 'DELETE' })).status).toBe(200)
    expect(await json(app.request('/api/voice/local/models'))).toMatchObject({ selectedSttModel: 'nemotron-en' })
  })
})
