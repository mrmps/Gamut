// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/test/test-utils'
import { LOCAL_VOICE_MODELS } from '@shared/lib/voice/local/catalog'
import { LocalVoiceModels } from './local-voice-models'

const updateSettings = vi.fn()
const installed = new Set(['nemotron-en', 'nemotron-multilingual', 'pocket-tts'])

vi.mock('@renderer/hooks/use-settings', () => ({
  useUpdateSettings: () => ({ mutateAsync: updateSettings, isPending: false }),
}))
vi.mock('@renderer/lib/api', () => ({
  apiFetch: vi.fn(async () => new Response(JSON.stringify({
    supported: true,
    models: LOCAL_VOICE_MODELS.map((model) => ({ ...model, installed: installed.has(model.id) })),
    downloads: [],
    selectedSttModel: 'nemotron-en',
    runtime: null,
    gpu: { supported: false, driver: false, installed: false },
  }))),
}))

describe('LocalVoiceModels', () => {
  beforeEach(() => {
    updateSettings.mockReset()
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
    expect(updateSettings).toHaveBeenCalledWith({ voice: { localSttModel: 'nemotron-multilingual' } })
  })

  it('cannot pick a model that is not downloaded', async () => {
    installed.delete('nemotron-multilingual')
    renderWithProviders(<LocalVoiceModels />)
    await screen.findByRole('radiogroup', { name: 'Dictation model' })
    const notDownloaded = screen.getAllByRole('radio')[1]
    expect(notDownloaded.getAttribute('aria-disabled')).toBe('true')

    fireEvent.click(notDownloaded)
    fireEvent.keyDown(notDownloaded, { key: ' ' })
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('opening the licence link does not change the choice', async () => {
    renderWithProviders(<LocalVoiceModels />)
    await screen.findByRole('radiogroup', { name: 'Dictation model' })
    fireEvent.click(screen.getAllByRole('link', { name: /NVIDIA Open Model License/ })[1])
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
