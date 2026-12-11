// @libsql-must-pass
import { mutateSettings } from '@shared/lib/config/settings'
import { getVoiceProvider } from '@shared/lib/voice'
import { patchVoiceSettings } from '@shared/lib/voice/routing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@shared/lib/db/testing/create-test-database'
import app from './index'

let handle: TestDatabase
let testDb: TestDatabase['db']
vi.mock('@shared/lib/db', () => ({ get db() { return testDb } }))

/**
 * The voice router moved from /api/stt to /api/voice when it outgrew speech
 * recognition (it also mints text-to-speech credentials).
 * The old prefix stays mounted: the speech-recognition polyfill is cached in
 * browsers for an hour and fetches its token from the prefix it was built
 * with, and third-party dashboards may have the old paths baked in. Assert
 * against the real app so a re-ordering or a dropped mount is caught.
 */
describe('voice routes answer under both prefixes', () => {
  // The voice settings are read from the app database.
  beforeEach(async () => {
    handle = await createTestDatabase()
    testDb = handle.db
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await handle.close()
  })

  it.each(['/api/voice/configured', '/api/stt/configured'])('%s', async (path) => {
    const res = await app.request(path)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ configured: expect.any(Boolean), supportsTts: expect.any(Boolean) })
  })
  it.each([
    ['deepgram', 'chained', 'deepgram'],
    ['openai', 'openai-live', 'openai-realtime'],
  ] as const)('preserves the iOS and watch contract on upgrade from %s', async (sttProvider, engine, protocol) => {
    await mutateSettings(s => {
      s.voice = { sttProvider }
      s.apiKeys = { openaiApiKey: 'private-key', deepgramApiKey: 'private-key' }
    })
    vi.spyOn(getVoiceProvider(sttProvider), 'mintEphemeralToken').mockResolvedValue('short-lived')
    for (const prefix of ['/api/stt', '/api/voice']) {
      const status = await (await app.request(prefix + '/configured')).json()
      expect(status).toMatchObject({
        configured: true, supportsTts: true, sttProvider, sttProtocol: protocol, conversationEngine: engine,
        voices: expect.any(Array), defaultVoice: expect.any(String),
      })
      expect(JSON.stringify(status)).not.toContain('private-key')
      expect(await (await app.request(prefix + '/token')).json()).toEqual({
        provider: sttProvider, protocol, token: 'short-lived',
      })
    }
  })

  it('routes mixed speech independently without advertising a Deepgram-only call to iOS', async () => {
    await mutateSettings(s => {
      s.apiKeys = { openaiApiKey: 'oa', deepgramApiKey: 'dg' }
      s.voice = { routing: { stt: 'deepgram', tts: 'openai', conversation: 'chained' } }
    })
    const status = await (await app.request('/api/voice/configured')).json()
    expect(status).toMatchObject({
      configured: true, supportsTts: false, conversationEngine: null, sttProtocol: 'deepgram',
      capabilities: { stt: true, tts: true, conversation: 'chained' },
    })
    const mint = vi.spyOn(getVoiceProvider('deepgram'), 'mintEphemeralToken').mockResolvedValue('token')
    expect(await (await app.request('/api/voice/token')).json()).toEqual({ provider: 'deepgram', protocol: 'deepgram', token: 'token' })
    expect(mint).toHaveBeenCalledWith('dg')
    const save = (ttsVoice: string | null) => app.request('/api/user-settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice: { ttsVoice } }),
    })
    expect((await save('aura-2-thalia-en')).status).toBe(400)
    expect((await save('cedar')).status).toBe(200)
    expect(await (await app.request('/api/voice/tts-session')).json()).toMatchObject({
      provider: 'openai', voice: 'cedar', connection: { transport: 'http' },
    })
    const switchTts = (tts: 'deepgram' | 'openai') => mutateSettings(s => {
      s.voice = patchVoiceSettings(s.voice, { routing: { tts } })
    })
    await switchTts('deepgram')
    expect((await save('aura-2-thalia-en')).status).toBe(200)
    expect((await (await app.request('/api/voice/tts-token')).json()).voice).toBe('aura-2-thalia-en')
    await switchTts('openai')
    expect((await (await app.request('/api/user-settings')).json()).voice).toEqual({ ttsVoice: 'cedar' })
    expect((await save(null)).status).toBe(200)
    await switchTts('deepgram')
    expect((await (await app.request('/api/user-settings')).json()).voice).toEqual({ ttsVoice: 'aura-2-thalia-en' })
  })

  it('provisions Tavus once on explicit setup and only offers it to video clients', async () => {
    await mutateSettings(s => {
      s.apiKeys = { tavusApiKey: 'private-key', deepgramApiKey: 'dg' }
      s.voice = { routing: { stt: 'deepgram', tts: 'deepgram', conversation: 'tavus' } }
    })
    const status = async () => (await app.request('/api/voice/configured')).json()
    const request = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ pal_id: 'p1' }))
      .mockResolvedValueOnce(Response.json({ tool_id: 't1' }))
      .mockResolvedValueOnce(Response.json({}))
    const setup = () => app.request('/api/settings/voice/tavus', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ faceId: 'r1', voiceId: 'v1' }),
    })
    expect((await status()).capabilities.videoConversation).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
    expect(await (await setup()).json()).toEqual({ faceId: 'r1', voiceId: 'v1', palId: 'p1' })
    expect((await setup()).status).toBe(200)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://tavusapi.com/v2/pals', 'https://tavusapi.com/v2/tools', 'https://tavusapi.com/v2/pals/p1/tools',
    ])
    const bodies = request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))
    expect(bodies[0]).toMatchObject({ default_face_id: 'r1', layers: { tts: { voice_id: 'v1' } } })
    expect(bodies[1]).toMatchObject({ name: 'gamut_agent_p1', delivery: { app_message: true }, on_resolve: 'generate_response' })
    expect(bodies[2]).toEqual({ tool_ids: ['t1'] })
    const configured = await status()
    expect(configured).toMatchObject({
      configured: true, supportsTts: false, sttProtocol: 'deepgram', conversationEngine: null,
      capabilities: { stt: true, tts: true, conversation: null, videoConversation: 'tavus' },
    })
    expect(JSON.stringify(configured)).not.toMatch(/private-key|palId|faceId|voiceId/)
    expect((await app.request('/api/voice/token?provider=tavus')).status).toBe(400)
    const change = await app.request('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKeys: { tavusApiKey: 'other-account' } }),
    })
    expect(change.status).toBe(200)
    expect((await status()).capabilities.videoConversation).toBeUndefined()
  })

  it('discards a new PAL and tool if the key changes during setup', async () => {
    await mutateSettings(s => { s.apiKeys = { tavusApiKey: 'first-account' } })
    const attach = Promise.withResolvers<Response>()
    const api = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ pal_id: 'p1' }))
      .mockResolvedValueOnce(Response.json({ tool_id: 't1' }))
      .mockReturnValueOnce(attach.promise)
      .mockResolvedValue(new Response(null, { status: 204 }))
    const saving = app.request('/api/settings/voice/tavus', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ faceId: 'r1' }),
    })
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
    await mutateSettings(s => { s.apiKeys = { tavusApiKey: 'second-account' } })
    attach.resolve(Response.json({}))
    expect((await saving).status).toBe(409)
    expect(api.mock.calls.slice(3)).toEqual(['pals/p1', 'tools/t1'].map(path => [
      'https://tavusapi.com/v2/' + path,
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'x-api-key': 'first-account' }) }),
    ]))
  })

  it('keeps avatar changes local and updates the same Tavus voice in place', async () => {
    await mutateSettings(s => {
      s.apiKeys = { tavusApiKey: 'private-key' }
      s.voice = { connections: { tavus: { palId: 'p1', faceId: 'r1' } } }
    })
    const save = (voiceId?: string) => app.request('/api/settings/voice/tavus', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ faceId: 'r2', voiceId, palId: 'untrusted' }),
    })
    const api = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'))
    const local = { faceId: 'r2', palId: 'p1' }
    expect(await (await save()).json()).toEqual(local)
    expect(api).not.toHaveBeenCalled()
    const start = Promise.withResolvers<Response>()
    api.mockReturnValueOnce(start.promise).mockResolvedValueOnce(Response.json({ pal_id: 'p1' }))
    const firstVoice = save('v1')
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1))
    expect((await save('v2')).status).toBe(409)
    start.resolve(Response.json({ pal_id: 'p1', layers: {} }))
    expect(await (await firstVoice).json()).toEqual({ ...local, voiceId: 'v1' })
    api.mockResolvedValueOnce(Response.json({ pal_id: 'p1', layers: { tts: { voice_id: 'v1' } } }))
      .mockResolvedValueOnce(Response.json({ pal_id: 'p1' }))
      .mockResolvedValueOnce(Response.json({ pal_id: 'p1', layers: { tts: { voice_id: 'v2' } } }))
      .mockResolvedValueOnce(Response.json({ pal_id: 'p1' }))
    expect(await (await save('v2')).json()).toEqual({ ...local, voiceId: 'v2' })
    expect(await (await save()).json()).toEqual(local)
    expect(api.mock.calls.every(([url]) => url === 'https://tavusapi.com/v2/pals/p1')).toBe(true)
    expect(api.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH', 'GET', 'PATCH'])
    expect(api.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      [{ op: 'add', path: '/layers/tts', value: { voice_id: 'v1' } }],
      [{ op: 'add', path: '/layers/tts/voice_id', value: 'v2' }],
      [{ op: 'remove', path: '/layers/tts/voice_id' }],
    ])
    // A rejected voice edit must leave the saved selection and tool in place.
    api.mockResolvedValueOnce(Response.json({ pal_id: 'p1', layers: { tts: {} } }))
      .mockResolvedValueOnce(new Response('private error', { status: 409 }))
    expect((await save('v3')).status).toBe(502)
    expect(await (await save()).json()).toEqual(local)
    expect(api).toHaveBeenCalledTimes(8)
  })

  it('allows a Live-only call without advertising dictation to the watch', async () => {
    await mutateSettings(s => {
      s.apiKeys = { openaiApiKey: 'oa' }
      s.voice = { routing: { stt: null, tts: null, conversation: 'openai' } }
    })
    expect(await (await app.request('/api/voice/configured')).json()).toMatchObject({
      configured: true, supportsTts: false, conversationEngine: 'openai-live',
      capabilities: { stt: false, tts: false, conversation: 'openai-live' },
    })
    expect((await (await app.request('/api/stt/configured')).json()).configured).toBe(false)
    expect((await app.request('/api/voice/token')).status).toBe(400)
    expect((await app.request('/api/voice/tts-session')).status).toBe(400)
  })
})
