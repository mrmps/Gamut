import type { VoiceProviderOption, VoiceProviderKeyConfig } from '../../contracts/presentation'

export const tavusOption: VoiceProviderOption = {
  value: 'tavus', label: 'Tavus', models: { conversation: 'Video avatar' },
  note: 'Tavus receives your microphone audio, recent conversation and agent replies. Your camera stays off.',
}

export const tavusKeyConfig: VoiceProviderKeyConfig = {
  envVar: 'TAVUS_API_KEY', placeholder: 'Tavus API key',
  apiKeyField: 'tavusApiKey', statusField: 'tavus',
  dashboardUrl: 'https://maker.tavus.io/dev/api-keys', dashboardLabel: 'Tavus Dashboard',
}
