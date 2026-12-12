// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderWithProviders } from '@renderer/test/test-utils'
import { LOCAL_VOICE_MODELS } from '@shared/lib/voice/local/catalog'
import { LocalVoiceModels, useRefreshVoiceOnInstall, type LocalModelsStatus } from './local-voice-models'

const installed = new Set(['nemotron-en', 'nemotron-multilingual', 'pocket-tts'])
const requests: Array<{ path: string; method: string }> = []

vi.mock('@renderer/lib/api', () => ({
  apiFetch: vi.fn(async (path: string, init?: RequestInit) => {
    requests.push({ path, method: init?.method ?? 'GET' })
    if (init?.method === 'DELETE') return new Response(JSON.stringify({ error: 'Could not remove the folder.' }), { status: 500 })
    if (init?.method) return new Response(JSON.stringify({}))
    return new Response(JSON.stringify({
      supported: true,
      models: LOCAL_VOICE_MODELS.map((model) => ({ ...model, installed: installed.has(model.id) })),
      downloads: [],
      selectedSttModel: 'nemotron-en',
      runtime: null,
      gpu: { supported: false, driver: false, installed: false },
    }))
  }),
}))

const writes = () => requests.filter((request) => request.method !== 'GET')

describe('LocalVoiceModels', () => {
  beforeEach(() => {
    requests.length = 0
    installed.clear()
    for (const id of ['nemotron-en', 'nemotron-multilingual', 'pocket-tts']) installed.add(id)
  })

  it('picks the dictation model with radios', async () => {
    renderWithProviders(<LocalVoiceModels />)
    const group = await screen.findByRole('radiogroup', { name: 'Dictation model' })
    const radios = screen.getAllByRole('radio')
    expect(group).toBeTruthy()
    // One radio per speech-to-text model; text-to-speech models have none.
    expect(radios).toHaveLength(LOCAL_VOICE_MODELS.filter((model) => model.kind === 'stt').length)
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(screen.queryByRole('button', { name: 'Use for dictation' })).toBeNull()

    fireEvent.click(radios[1])
    await waitFor(() => expect(writes()).toEqual([{ path: '/api/voice/local/models/nemotron-multilingual/dictation', method: 'PUT' }]))
  })

  it('cannot pick a model that is not downloaded', async () => {
    installed.delete('nemotron-multilingual')
    renderWithProviders(<LocalVoiceModels />)
    await screen.findByRole('radiogroup', { name: 'Dictation model' })
    const notDownloaded = screen.getAllByRole('radio')[1]
    expect(notDownloaded.getAttribute('aria-disabled')).toBe('true')

    fireEvent.click(notDownloaded)
    fireEvent.keyDown(notDownloaded, { key: ' ' })
    expect(writes()).toEqual([])
  })

  it('opening the licence link does not change the choice', async () => {
    renderWithProviders(<LocalVoiceModels />)
    await screen.findByRole('radiogroup', { name: 'Dictation model' })
    fireEvent.click(screen.getAllByRole('link', { name: /NVIDIA Open Model License/ })[1])
    expect(writes()).toEqual([])
  })
  it('says why a request was refused', async () => {
    renderWithProviders(<LocalVoiceModels />)
    await screen.findByRole('radiogroup', { name: 'Dictation model' })
    fireEvent.click(screen.getAllByRole('button', { name: /Delete Nemotron Speech/ })[0])
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not remove the folder.')
    expect(writes()).toEqual([{ path: '/api/voice/local/models/nemotron-en', method: 'DELETE' }])
  })

  it('an install that lands refreshes what voice can do, but loading the list does not', () => {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    const status = (ids: string[]) => ({ models: LOCAL_VOICE_MODELS.map((model) => ({ ...model, installed: ids.includes(model.id) })) }) as LocalModelsStatus
    const { rerender } = renderHook(({ value }: { value?: LocalModelsStatus }) => useRefreshVoiceOnInstall(value), {
      initialProps: { value: undefined as LocalModelsStatus | undefined },
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    rerender({ value: status(['pocket-tts']) })
    expect(invalidate).not.toHaveBeenCalled()
    rerender({ value: status(['pocket-tts', 'nemotron-en']) })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['voice-configured'] })
  })
})
