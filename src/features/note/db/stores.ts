import * as t from '@/db/schema'
import { recordStore } from '@/db/store'

import type { Chat, ChatMessage, Database, Page, Person, Setting, SyncedBlock, View, WidgetChat } from './types'

/** S-Note's and Ask Sensei's tables. `repo.ts` is the API the app uses; this is where the rows are described. */
export const pagesStore = recordStore<Page>(t.notePages, { columns: (p) => ({ parentId: p.parentId }) })
export const databasesStore = recordStore<Database>(t.noteDatabases)
export const viewsStore = recordStore<View>(t.noteViews, {
  columns: (v) => ({ ownerId: v.ownerId, databaseId: v.databaseId }),
})
export const syncedStore = recordStore<SyncedBlock>(t.noteSynced)
export const peopleStore = recordStore<Person>(t.notePeople)
export const settingsStore = recordStore<Setting>(t.noteSettings)
export const chatsStore = recordStore<Chat>(t.noteChats, { columns: (c) => ({ updatedAt: c.updatedAt }) })
export const chatMessagesStore = recordStore<ChatMessage>(t.noteChatMessages, {
  columns: (m) => ({ chatId: m.chatId, createdAt: m.createdAt }),
})
export const widgetChatsStore = recordStore<WidgetChat>(t.noteWidgetChats, { columns: (c) => ({ updatedAt: c.updatedAt }) })
