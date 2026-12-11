import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@renderer/lib/api'
import { Button } from '@renderer/components/ui/button'
import { Label } from '@renderer/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/components/ui/select'
import type { TavusCatalog, TavusConnection, TavusSelection } from '@shared/lib/voice/tavus-types'

const endpoint = '/api/settings/voice/tavus'

export function TavusSettings({ connection }: { connection?: TavusConnection }) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<TavusSelection & { palId?: string }>()
  // Replacing the API key clears the connection. Discard edits for its old PAL.
  const palId = connection?.palId
  const { faceId = '', voiceId } = (draft?.palId === palId ? draft : undefined) ?? connection ?? {}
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
  const save = useMutation({
    mutationFn: async () => {
      const response = await apiFetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faceId, voiceId }),
      })
      if (!response.ok) throw new Error((await response.json()).error || 'Could not save Tavus settings.')
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['settings'], exact: true }),
        client.invalidateQueries({ queryKey: ['voice-configured'] }),
      ])
      setDraft(undefined)
    },
  })

  if (catalog.isPending) return <p className="text-xs text-muted-foreground">Loading Tavus avatars…</p>
  if (catalog.isError) return (
    <div className="flex items-center gap-2 text-xs text-destructive" role="alert">
      {catalog.error.message}
      <Button size="sm" variant="soft" onClick={() => catalog.refetch()}>Retry</Button>
    </div>
  )
  const { faces, voices } = catalog.data
  const changed = faceId !== connection?.faceId || voiceId !== connection?.voiceId
  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="tavus-avatar">Avatar</Label>
          <Select value={faceId} onValueChange={faceId => setDraft({ palId, faceId, voiceId })} disabled={save.isPending}>
            <SelectTrigger id="tavus-avatar" className="w-full"><SelectValue placeholder="Choose avatar" /></SelectTrigger>
            <SelectContent>
              {faceId && !faces.some(face => face.id === faceId) && <SelectItem value={faceId} disabled>{faceId} (unavailable)</SelectItem>}
              {faces.map(face => <SelectItem key={face.id} value={face.id}>{face.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="tavus-voice">Voice</Label>
          <Select value={voiceId || 'default'} onValueChange={id => setDraft({ palId, faceId, voiceId: id === 'default' ? undefined : id })} disabled={save.isPending}>
            <SelectTrigger id="tavus-voice" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Avatar default</SelectItem>
              {voiceId && !voices.some(voice => voice.id === voiceId) && <SelectItem value={voiceId} disabled>{voiceId} (unavailable)</SelectItem>}
              {voices.map(voice => <SelectItem key={voice.id} value={voice.id}>{voice.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      {!faces.length && <p className="text-xs text-muted-foreground">No avatars are ready in your Tavus account.</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!faceId || !changed || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        {save.isSuccess && !changed && <span role="status" className="text-xs text-muted-foreground">Saved</span>}
      </div>
      {save.error && changed && <p role="alert" className="text-xs text-destructive">{save.error.message}</p>}
    </div>
  )
}
