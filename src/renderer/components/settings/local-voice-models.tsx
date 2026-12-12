import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { Check, Download, ExternalLink, Loader2, Trash2, X } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Progress } from '@renderer/components/ui/progress'
import { apiFetch } from '@renderer/lib/api'
import type { LocalVoiceModel } from '@shared/lib/voice/local/catalog'
import type { LocalModelDownload } from '@shared/lib/voice/local/model-download'
import type { WorkerRuntimeInfo } from '@shared/lib/voice/local/worker-protocol'
import type { GpuRuntimeStatus } from '@shared/lib/voice/local/gpu-runtime'
import { RadioIndicator } from './provider-card'

export interface LocalModelsStatus {
  supported: boolean
  models: Array<LocalVoiceModel & { installed: boolean }>
  downloads: LocalModelDownload[]
  selectedSttModel: string | null
  runtime: WorkerRuntimeInfo | null
  gpu: GpuRuntimeStatus
}

const QUERY_KEY = ['voice-local-models']

function megabytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

const PHASE_LABEL: Record<LocalModelDownload['phase'], string> = {
  starting: 'Starting',
  downloading: 'Downloading',
  verifying: 'Checking',
  unpacking: 'Unpacking',
}

/** What Local can download and has, admin-only like the provider choice. */
export function useLocalModels({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<LocalModelsStatus>({
    queryKey: QUERY_KEY,
    enabled,
    queryFn: async () => {
      const res = await apiFetch('/api/voice/local/models')
      if (!res.ok) throw new Error(`Voice models could not be loaded (${res.status}).`)
      return res.json() as Promise<LocalModelsStatus>
    },
    // Poll while something downloads; the bar moves and an install lands.
    refetchInterval: (query) => (query.state.data?.downloads.some((download) => download.state === 'running') ? 1000 : false),
  })
}

function runtimeLine(status: LocalModelsStatus): string {
  const runtime = status.runtime
  if (!runtime) return status.gpu.driver && status.gpu.installed ? 'Will use the GPU when a model first loads.' : 'Runs on the CPU, 2 threads per model. Models load on first use.'
  if (runtime.provider === 'cuda') return `Speech-to-text runs on the NVIDIA GPU (CUDA); speech is generated on the CPU, ${runtime.threads} threads.`
  const fallback = runtime.gpuFallbackReason ? ` GPU runtime present but not used: ${runtime.gpuFallbackReason}` : ''
  return `Running on the CPU, ${runtime.threads} threads per model.${fallback}`
}

function ModelRow({ model, download, selected, onSelect, busy, act }: {
  model: LocalModelsStatus['models'][number]
  download?: LocalModelDownload
  selected: boolean
  onSelect?: () => void
  busy: boolean
  act: (action: 'download' | 'cancel' | 'delete') => void
}) {
  const running = download?.state === 'running'
  const failed = download?.state === 'failed'
  const percent = download && download.totalBytes ? (download.completedBytes / download.totalBytes) * 100 : 0
  const details = (
    <div className="min-w-0 space-y-0.5">
      <div className="flex items-center gap-2 text-xs font-medium">
        {model.label}
        {model.installed && !onSelect && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/10 text-green-700 dark:text-green-400">Downloaded</span>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">{model.description}</p>
      <p className="text-[11px] text-muted-foreground">
        {megabytes(model.archive.sizeBytes)} download · {megabytes(model.installedBytes)} on disk · {model.languageSummary} ·{' '}
        <a
          href={model.license.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline inline-flex items-center gap-0.5"
          onClick={(e) => e.stopPropagation()}
        >
          {model.license.name}<ExternalLink className="h-3 w-3" />
        </a>
      </p>
      {model.license.notice && <p className="text-[11px] text-muted-foreground">{model.license.notice}</p>}
    </div>
  )
  // Only a downloaded model can be chosen; the others show their radio empty and dimmed beside Download.
  const choosable = model.installed && !busy
  const choose = () => { if (choosable && !selected) onSelect?.() }
  return (
    <div className="py-3 px-4 space-y-2" data-testid={`local-voice-model-${model.id}`}>
      <div className="flex items-start justify-between gap-3">
        {onSelect ? (
          // A div rather than a <button>: the details carry a real link (the licence).
          <div
            role="radio"
            aria-checked={selected}
            aria-disabled={!choosable || undefined}
            tabIndex={model.installed ? 0 : -1}
            onClick={choose}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault()
                choose()
              }
            }}
            className={`flex min-w-0 flex-1 items-start gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
              model.installed ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            <RadioIndicator selected={selected} disabled={!model.installed} />
            {details}
          </div>
        ) : details}
        <div className="flex shrink-0 items-center gap-2">
          {model.installed ? (
            <Button size="sm" variant="ghost" onClick={() => act('delete')} disabled={busy} aria-label={`Delete ${model.label}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          ) : running ? (
            <Button size="sm" variant="ghost" onClick={() => act('cancel')} disabled={busy} aria-label={`Cancel downloading ${model.label}`}>
              <X className="h-4 w-4" />
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => act('download')} disabled={busy}>
              <Download className="h-4 w-4 mr-1" />{failed ? 'Retry' : 'Download'}
            </Button>
          )}
        </div>
      </div>
      {running && download && (
        <div className="space-y-1">
          <Progress percent={percent} role="progressbar" aria-label={`Downloading ${model.label}`} aria-valuenow={Math.floor(percent)} aria-valuemin={0} aria-valuemax={100} />
          <p className="text-[11px] text-muted-foreground">
            {PHASE_LABEL[download.phase]} {download.totalBytes ? `${megabytes(download.completedBytes)} of ${megabytes(download.totalBytes)}` : ''}
          </p>
        </div>
      )}
      {failed && <p className="text-xs text-destructive">{download?.error}</p>}
    </div>
  )
}

/**
 * An install or delete that lands changes what voice can do (dictation, voices, the Test row).
 * Called where the Local connection is always mounted, so it runs while its models are folded away.
 */
export function useRefreshVoiceOnInstall(status: LocalModelsStatus | undefined) {
  const queryClient = useQueryClient()
  const installedCount = status?.models.filter((model) => model.installed).length
  const lastInstalled = useRef(installedCount)
  useEffect(() => {
    if (installedCount !== undefined && lastInstalled.current !== undefined && installedCount !== lastInstalled.current) {
      void queryClient.invalidateQueries({ queryKey: ['voice-configured'] })
    }
    lastInstalled.current = installedCount
  }, [installedCount, queryClient])
}

const LIST_CLASS = 'rounded-card border border-border/60 divide-y divide-border/50 overflow-hidden'

function ModelGroup({ title, help, children, ...props }: { title: string; help: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className="space-y-2" {...props}>
      <div>
        <div className="text-xs font-medium">{title}</div>
        <p className="text-[11px] text-muted-foreground mt-0.5">{help}</p>
      </div>
      {children}
    </div>
  )
}

/** The Local connection's settings: which models are on this computer, getting more, and the one dictation uses. */
export function LocalVoiceModels() {
  const { data, isLoading, error } = useLocalModels()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  if (isLoading) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading models" />
  if (error || !data) return <p className="text-xs text-destructive">{error instanceof Error ? error.message : 'Voice models could not be loaded.'}</p>
  if (!data.supported) return <p className="text-xs text-muted-foreground">This server cannot run speech models. Pick another provider.</p>

  /** One request at a time; what went wrong shows above the lists until the next one. */
  const request = async (path: string, method: 'POST' | 'PUT' | 'DELETE', failure: string) => {
    setBusy(true)
    setActionError(null)
    try {
      const res = await apiFetch(path, { method })
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: string } | null
        setActionError(body?.error ?? `${failure} (${res.status}).`)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : failure)
    } finally {
      setBusy(false)
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    }
  }

  const act = (model: LocalVoiceModel, action: 'download' | 'cancel' | 'delete') => {
    if (action === 'download') return request(`/api/voice/local/models/${model.id}/download`, 'POST', `Could not download ${model.label}`)
    if (action === 'cancel') return request(`/api/voice/local/models/${model.id}/download`, 'DELETE', 'Could not cancel the download')
    return request(`/api/voice/local/models/${model.id}`, 'DELETE', `Could not delete ${model.label}`)
  }

  const select = (model: LocalVoiceModel) => request(`/api/voice/local/models/${model.id}/dictation`, 'PUT', `Could not use ${model.label} for dictation`)

  const group = (kind: LocalVoiceModel['kind']) => data.models.filter((model) => model.kind === kind).map((model) => (
    <ModelRow
      key={model.id}
      model={model}
      download={data.downloads.find((entry) => entry.model === model.id)}
      selected={model.installed && data.selectedSttModel === model.id}
      onSelect={kind === 'stt' ? () => { void select(model) } : undefined}
      busy={busy}
      act={(action) => { void act(model, action) }}
    />
  ))

  return (
    <>
      {actionError && <p className="text-xs text-destructive" role="alert" data-testid="local-voice-action-error">{actionError}</p>}
      <ModelGroup title="Speech-to-text model" help="Dictation and voice mode use the model you pick." data-testid="local-voice-stt-models">
        <div className={LIST_CLASS} role="radiogroup" aria-label="Dictation model">{group('stt')}</div>
      </ModelGroup>
      <ModelGroup title="Text-to-speech models" help="Each downloaded model adds its voices to the voice picker." data-testid="local-voice-tts-models">
        <div className={LIST_CLASS}>{group('tts')}</div>
      </ModelGroup>
      <p className="text-[11px] text-muted-foreground flex items-center gap-1" data-testid="local-voice-runtime">
        {data.runtime?.provider === 'cuda' && <Check className="h-3 w-3" />}
        {runtimeLine(data)}
      </p>
    </>
  )
}
