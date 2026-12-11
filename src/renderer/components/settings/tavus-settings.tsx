import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@renderer/lib/api'
import { Button } from '@renderer/components/ui/button'
import { Label } from '@renderer/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/components/ui/select'
import type { TavusCatalog, TavusConnection } from '@shared/lib/voice/tavus-types'

const endpoint = '/api/settings/voice/tavus'

export function TavusSettings({ connection }: { connection?: TavusConnection }) {
  const client = useQueryClient()
  const [faceId, setFaceId] = useState(connection?.faceId ?? '')
  const [voiceId, setVoiceId] = useState(connection?.voiceId ?? '')
  const catalog = useQuery({
    queryKey: ['settings', 'voice', 'tavus'],
    queryFn: async (): Promise<TavusCatalog> => {
      const response = await apiFetch(endpoint)
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load Tavus avatars.')
      return data
    },
    retry: false,
  })
  const setup = useMutation({
    mutationFn: async () => {
      const response = await apiFetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faceId, voiceId: voiceId || undefined }),
      })
      if (!response.ok) throw new Error((await response.json()).error || 'Could not connect Tavus.')
    },
    onSuccess: () => Promise.all([
      client.invalidateQueries({ queryKey: ['settings'] }),
      client.invalidateQueries({ queryKey: ['voice-configured'] }),
    ]),
  })

  if (catalog.isPending) return <p className="text-xs text-muted-foreground">Loading Tavus avatars…</p>
  if (catalog.isError) return (
    <div className="flex items-center gap-2 text-xs text-destructive" role="alert">
      {catalog.error.message}
      <Button size="sm" variant="soft" onClick={() => catalog.refetch()}>Retry</Button>
    </div>
  )
  const { faces, voices } = catalog.data
  const changed = connection?.faceId !== faceId || (connection.voiceId ?? '') !== voiceId
  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="tavus-avatar">Avatar</Label>
          <Select value={faceId} onValueChange={setFaceId} disabled={setup.isPending}>
            <SelectTrigger id="tavus-avatar" className="w-full"><SelectValue placeholder="Choose avatar" /></SelectTrigger>
            <SelectContent>
              {faces.map(face => <SelectItem key={face.id} value={face.id}>{face.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="tavus-voice">Voice</Label>
          <Select value={voiceId || 'default'} onValueChange={id => setVoiceId(id === 'default' ? '' : id)} disabled={setup.isPending}>
            <SelectTrigger id="tavus-voice" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Avatar default</SelectItem>
              {voices.map(voice => <SelectItem key={voice.id} value={voice.id}>{voice.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {!faces.length ? 'No avatars are ready in your Tavus account.' : !changed
          ? 'Connected. Select Tavus under Voice mode to use this avatar.'
          : 'Gamut will create a PAL and an agent tool in your Tavus account.' + (connection ? ' Your previous PAL will remain in Tavus.' : '')}
      </p>
      {changed && <Button size="sm" disabled={!faceId || setup.isPending} onClick={() => setup.mutate()}>
        {setup.isPending ? 'Connecting…' : 'Create PAL & connect'}
      </Button>}
      {setup.error && <p role="alert" className="text-xs text-destructive">{setup.error.message}</p>}
    </div>
  )
}
