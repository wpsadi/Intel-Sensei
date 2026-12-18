import { episodesStore, proceduresStore, semanticStore, sessionStore } from '@/ai/memory/db'
import type { VectorRecord } from '@/ai/memory/types'
import { vectorIndex } from '@/ai/memory/vector/vector-client'
import { skillsStore } from '@/ai/skills/db'
import { usageStore } from '@/ai/usage/db'
import type { RecordStore } from '@/db/store'
import { terminalStore } from '@/features/ask-sensei/terminal/terminal-db'
import {
  chatMessagesStore,
  chatsStore,
  databasesStore,
  pagesStore,
  peopleStore,
  settingsStore,
  syncedStore,
  viewsStore,
  widgetChatsStore,
} from '@/features/note/db/stores'
import { filesStore, s3dChatsStore, s3dDocsStore, s3dSettingsStore, s3dVersionsStore } from '@/features/s-3d/db'
import { sdrawChatsStore, sdrawFilesStore, sdrawSettingsStore } from '@/features/s-draw/s-draw.db'
import { grantsStore } from '@/pages/s-browse.db'

import { resealBlobs } from './blob'
import { resealSecrets } from './secrets'

/**
 * Every collection the app keeps. `database` and `name` are how backups name it: the names the app's data had in its
 * first IndexedDB version, so a backup made at any time can be imported.
 */
export interface Collection {
  database: string
  name: string
  /** Every record, as the app sees it. */
  list(): Promise<unknown[]>
  /** Saves a record, replacing the one with the same key. */
  put(record: never): Promise<void>
  /** Rewrites every record in the vault's current mode, in one go. */
  reseal?(): Promise<void>
}

const of = <T extends object>(database: string, name: string, store: RecordStore<T>): Collection => ({
  database,
  name,
  list: () => store.list(),
  put: (record) => store.put(record as T),
  reseal: () => store.reseal(),
})

/** Embeddings are plain records: searching them needs the numbers. */
const vectors: Collection = {
  database: 'sensei-memory',
  name: 'vectors',
  list: () => vectorIndex.all(),
  put: (record) => vectorIndex.putMany([record as VectorRecord]),
}

export const COLLECTIONS: Collection[] = [
  of('snote', 'pages', pagesStore),
  of('snote', 'databases', databasesStore),
  of('snote', 'views', viewsStore),
  of('snote', 'synced', syncedStore),
  of('snote', 'people', peopleStore),
  of('snote', 'settings', settingsStore),
  of('snote', 'chats', chatsStore),
  of('snote', 'chatMessages', chatMessagesStore),
  of('snote', 'widgetChats', widgetChatsStore),
  of('s3d', 'docs', s3dDocsStore),
  of('s3d', 'versions', s3dVersionsStore),
  of('s3d', 'files', filesStore),
  of('s3d', 'chats', s3dChatsStore),
  of('s3d', 'settings', s3dSettingsStore),
  of('sensei-s-draw', 'workspace', sdrawFilesStore),
  of('sensei-sdraw-chats', 'chats', sdrawChatsStore),
  of('sdraw', 'settings', sdrawSettingsStore),
  of('sensei-memory', 'semantic', semanticStore),
  of('sensei-memory', 'episodes', episodesStore),
  of('sensei-memory', 'procedures', proceduresStore),
  of('sensei-memory', 'session', sessionStore),
  vectors,
  of('sensei-usage', 'logs', usageStore),
  of('sensei-skills', 'skills', skillsStore),
  of('sensei-terminals', 'sessions', terminalStore),
  of('sensei-sbrowse', 'grants', grantsStore),
]

/** The collection an old store maps to, or undefined for a store this version does not keep. */
export const collectionOf = (database: string, name: string) => COLLECTIONS.find((c) => c.database === database && c.name === name)

/**
 * Rewrites everything in the mode the vault is in now: encrypted when it is encrypting, plain when it is not.
 * Reads accept both forms, so this is safe to run again after an interruption.
 */
export async function resealAll() {
  for (const collection of COLLECTIONS) {
    // Embeddings never change form.
    await collection.reseal?.()
  }
  await resealBlobs()
  await resealSecrets()
}
