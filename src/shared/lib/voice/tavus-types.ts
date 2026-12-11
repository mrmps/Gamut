import { z } from 'zod'

export const tavusId = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/)
export const tavusSelectionSchema = z.object({ faceId: tavusId, voiceId: tavusId.optional() })
export const tavusConnectionSchema = tavusSelectionSchema.extend({ palId: tavusId })
export type TavusSelection = z.infer<typeof tavusSelectionSchema>
export type TavusConnection = z.infer<typeof tavusConnectionSchema>
export interface TavusCatalog {
  faces: { id: string; name: string }[]
  voices: { id: string; name: string }[]
}
