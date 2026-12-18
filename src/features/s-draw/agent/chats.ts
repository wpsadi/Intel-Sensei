import { sdrawChatsStore, sdrawFilesStore } from '../s-draw.db'
import type { IDrawChat } from '../s-draw.types'

export const drawChats = {
  all: (fileId: string) => sdrawChatsStore.list({ where: { fileId }, orderBy: { column: 'updatedAt', direction: 'desc' } }),
  get: async (fileId: string, id: string) => (await sdrawChatsStore.list({ where: { fileId, id }, limit: 1 }))[0],
  put: async (chat: IDrawChat) => {
    // A conversation always belongs to a drawing file that exists.
    if (!(await sdrawFilesStore.get(chat.fileId))) throw new Error('This conversation needs a saved drawing file')
    const existing = await sdrawChatsStore.get(chat.id)
    if (existing && existing.fileId !== chat.fileId) throw new Error('This conversation belongs to another drawing file')
    await sdrawChatsStore.put(chat)
  },
  remove: (fileId: string, id: string) => sdrawChatsStore.removeWhere({ fileId, id }),
}
