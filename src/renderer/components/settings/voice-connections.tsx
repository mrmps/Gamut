import { useState, type ReactNode } from 'react'
import { ChevronDown, ExternalLink } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@renderer/components/ui/collapsible'
import { useDialogs } from '@renderer/context/dialog-context'
import { useSettings } from '@renderer/hooks/use-settings'
import { PROVIDER_CONFIG, VOICE_PROVIDER_OPTIONS, isApiKeyProvider, type ApiKeyProvider } from '@renderer/lib/voice/registry/catalog'
import { readAloud } from '@renderer/lib/voice/services/read-aloud'
import type { VoiceProvider } from '@shared/lib/config/settings'
import type { VoiceRouting } from '@shared/lib/voice/routing'
import { cn } from '@shared/lib/utils/cn'
import { LocalVoiceModels, useRefreshVoiceOnInstall, type LocalModelsStatus } from './local-voice-models'
import { ProviderApiKeyInput } from './provider-api-key-input'
import { SettingField, SettingsSection } from './setting-row'

/** Why a provider cannot take a role right now, by provider ('chained' for voice mode's composed engine). */
export type UnavailableReasons = Partial<Record<VoiceProvider | 'chained', string>>

const ROLE_NAMES: Record<keyof VoiceRouting, string> = {
  stt: 'Speech-to-text',
  tts: 'Text-to-speech',
  conversation: 'Voice mode',
}
const ROLES = Object.keys(ROLE_NAMES) as (keyof VoiceRouting)[]

/**
 * One connection: a header that says whether it is ready and what it is used for,
 * folding away everything it is set up with. A connection in use that cannot
 * serve its role opens by itself, until the person folds it.
 */
function ConnectionSection({ provider, status, roles, attention, children }: {
  provider: VoiceProvider
  status?: ReactNode
  roles: (keyof VoiceRouting)[]
  attention: boolean
  children: ReactNode
}) {
  const [picked, setPicked] = useState<boolean | null>(null)
  const option = VOICE_PROVIDER_OPTIONS.find(p => p.value === provider)
  return (
    <Collapsible
      open={picked ?? attention}
      onOpenChange={setPicked}
      className="rounded-card border border-border/60 bg-background"
      data-testid={`voice-connection-${provider}`}
    >
      <CollapsibleTrigger className="flex w-full items-center gap-3 rounded-card px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform [[data-state=closed]>&]:-rotate-90" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{option?.label ?? provider}</div>
          {status && <div className={cn('mt-0.5 text-[11px]', attention ? 'text-destructive' : 'text-muted-foreground')}>{status}</div>}
        </div>
        {roles.length > 0 && (
          <div className="flex shrink-0 flex-wrap justify-end gap-1">
            {roles.map(role => (
              <span key={role} className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{ROLE_NAMES[role]}</span>
            ))}
          </div>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 border-t border-border/50 px-4 py-4">
        {option?.note && <p className="text-[11px] text-muted-foreground">{option.note}</p>}
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ApiKeyField({ provider, routing, disabled }: { provider: ApiKeyProvider; routing: VoiceRouting; disabled: boolean }) {
  const { data: settings } = useSettings()
  const config = PROVIDER_CONFIG[provider]
  const source = settings?.apiKeyStatus?.[config.statusField]?.source
  return (
    <ProviderApiKeyInput
      providerId={provider}
      label="API key"
      apiKeySettingsField={config.apiKeyField}
      apiKeyStatusKey={config.statusField}
      validationEndpoint="/api/settings/validate-stt-key"
      envVarName={config.envVar}
      placeholder={config.placeholder}
      showNotConfiguredAlert={false}
      showRemoveConfirm={false}
      disabled={disabled}
      layout="rows"
      // A reader holding the old key's credentials has to fetch new ones.
      onKeyChange={() => { if (routing.tts === provider) readAloud.resetConnection() }}
      helpText={
        source === 'settings' ? 'Saved on this server. Enter a new key to replace it.'
          : source === 'env' ? `Save a key here to override ${config.envVar}.`
            : (
              <>
                Get one from the{' '}
                <a href={config.dashboardUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                  {config.dashboardLabel}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </>
            )
      }
    />
  )
}

function keyStatus(source: 'settings' | 'env' | 'none' | undefined, envVar: string): string | undefined {
  if (source === 'settings') return 'API key saved'
  if (source === 'env') return `API key from ${envVar}`
  return source ? 'No API key' : undefined
}

function localStatus(status: LocalModelsStatus | undefined): string | undefined {
  if (!status) return undefined
  if (!status.supported) return 'This server cannot run speech models'
  const installed = status.models.filter(model => model.installed)
  return installed.length ? `Downloaded: ${installed.map(model => model.label).join(', ')}` : 'No models downloaded'
}

/**
 * Settings → Voice: every connection the providers above can use, each holding
 * all of its own settings. The default voice belongs to the connection that
 * reads aloud, since each connection has its own voices.
 */
export function VoiceConnections({ routing, unavailableFor, platformConnected, localOffered, localModels, disabled, ttsSettings }: {
  routing: VoiceRouting
  unavailableFor: Record<keyof VoiceRouting, UnavailableReasons>
  platformConnected: boolean
  localOffered: boolean
  localModels: LocalModelsStatus | undefined
  disabled: boolean
  /** Rows only the text-to-speech connection carries (the workspace's default voice). */
  ttsSettings?: ReactNode
}) {
  const { openSettings } = useDialogs()
  const { data: settings } = useSettings()
  useRefreshVoiceOnInstall(localOffered ? localModels : undefined)

  const providers = VOICE_PROVIDER_OPTIONS.map(p => p.value).filter(provider => provider !== 'local' || localOffered)
  return (
    <SettingsSection title="Connections">
      <div className="space-y-2">
        {providers.map(provider => {
          const roles = ROLES.filter(role => routing[role] === provider)
          const attention = roles.some(role => !!unavailableFor[role][provider])
          const extra = routing.tts === provider ? ttsSettings : undefined
          if (provider === 'platform') {
            return (
              <ConnectionSection key={provider} provider={provider} roles={roles} attention={attention} status={platformConnected ? 'Signed in' : 'Sign in required'}>
                <SettingField
                  name="Platform account"
                  right={<Button size="sm" variant="soft" onClick={() => openSettings('platform')}>Account settings</Button>}
                />
                {extra}
              </ConnectionSection>
            )
          }
          if (isApiKeyProvider(provider)) {
            const config = PROVIDER_CONFIG[provider]
            return (
              <ConnectionSection key={provider} provider={provider} roles={roles} attention={attention} status={keyStatus(settings?.apiKeyStatus?.[config.statusField]?.source, config.envVar)}>
                <ApiKeyField provider={provider} routing={routing} disabled={disabled} />
                {extra}
              </ConnectionSection>
            )
          }
          return (
            <ConnectionSection key={provider} provider={provider} roles={roles} attention={attention} status={localStatus(localModels)}>
              <LocalVoiceModels />
              {extra}
            </ConnectionSection>
          )
        })}
      </div>
    </SettingsSection>
  )
}
