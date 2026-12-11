import { Hono, type Context } from 'hono'
import { Authenticated, IsAdmin } from '../middleware/auth'
import { getSettings, mutateSettings } from '@shared/lib/config/settings'
import { getServerCapabilities } from '@shared/lib/facts/server-facts'
import { findLocalVoiceModel } from '@shared/lib/voice/local/catalog'
import { deleteLocalModel, isLocalModelInstalled, localModelSummaries, resolveLocalSttModel, workerModelSpec } from '@shared/lib/voice/local/model-store'
import { cancelLocalModelDownload, listLocalModelDownloads, startLocalModelDownload } from '@shared/lib/voice/local/model-download'
import { voiceWorker } from '@shared/lib/voice/local/worker-host'
import { gpuRuntimeStatus } from '@shared/lib/voice/local/gpu-runtime'

/** /api/voice/local: the Local voice provider's models. Dictation itself is a socket (`main/local-voice-socket.ts`). */
const voiceLocal = new Hono()

voiceLocal.use('*', Authenticated())

// The Local provider's models: what can be downloaded, what is, and what is
// downloading. Deployment-wide, like the provider choice, so admins only.
voiceLocal.get('/models', IsAdmin(), async (c) => {
  const settings = await getSettings()
  return c.json({
    supported: getServerCapabilities().canRunVoiceModels,
    models: localModelSummaries(),
    downloads: await listLocalModelDownloads(),
    selectedSttModel: resolveLocalSttModel(settings.voice?.connections?.local?.sttModel)?.id ?? null,
    runtime: voiceWorker.runtime(),
    gpu: gpuRuntimeStatus(),
  })
})

function localModelParam(c: Context) {
  const model = findLocalVoiceModel(c.req.param('id') ?? '')
  if (!model) return c.json({ error: 'Unknown voice model' }, 404)
  if (!getServerCapabilities().canRunVoiceModels) return c.json({ error: 'Local voice models are not available on this server.' }, 400)
  return model
}

// The model Local dictates with. Kept on the Local connection, so it stays
// picked while another provider dictates.
voiceLocal.put('/models/:id/dictation', IsAdmin(), async (c) => {
  const model = localModelParam(c)
  if (model instanceof Response) return model
  if (model.kind !== 'stt') return c.json({ error: 'That model does not transcribe speech.' }, 400)
  if (!isLocalModelInstalled(model)) return c.json({ error: 'Download the model first.' }, 400)
  await mutateSettings((settings) => {
    const voice = settings.voice ?? {}
    const connections = voice.connections ?? {}
    settings.voice = { ...voice, connections: { ...connections, local: { ...connections.local, sttModel: model.id } } }
  })
  return c.json({ selectedSttModel: model.id })
})

voiceLocal.post('/models/:id/download', IsAdmin(), async (c) => {
  const model = localModelParam(c)
  if (model instanceof Response) return model
  await startLocalModelDownload(model)
  return c.json({ started: true }, 202)
})

voiceLocal.delete('/models/:id/download', IsAdmin(), async (c) => {
  const model = localModelParam(c)
  if (model instanceof Response) return model
  await cancelLocalModelDownload(model)
  return c.json({ cancelled: true })
})

voiceLocal.delete('/models/:id', IsAdmin(), async (c) => {
  const model = localModelParam(c)
  if (model instanceof Response) return model
  await deleteLocalModel(model)
  // Loaded models are in memory, so sessions using this one finish; the worker drops it after them.
  voiceWorker.unload(workerModelSpec(model))
  return c.json({ deleted: true })
})

export default voiceLocal
