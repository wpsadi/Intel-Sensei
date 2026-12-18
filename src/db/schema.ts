/**
 * The object stores of the app's one IndexedDB database. Every record is kept whole in `data` (sealed by the vault when
 * it is encrypting) beside the plain columns that queries filter and sort on; `indexes` lists the columns that get an
 * IndexedDB index. Add a store or an index here and raise `DB_VERSION` in `client.ts`; never rename or remove one.
 */
export interface Table {
  /** The object store's name. */
  readonly name: string
  /** The property that is each record's primary key. */
  readonly key: string
  /** Plain columns with an index, for looking records up by that column. */
  readonly indexes: readonly string[]
}

const table = (name: string, key: string, ...indexes: string[]): Table => ({ name, key, indexes })

/* ----------------------------------- S-Note ----------------------------------- */

export const notePages = table('note_pages', 'id', 'parentId')
export const noteDatabases = table('note_databases', 'id')
export const noteViews = table('note_views', 'id', 'ownerId', 'databaseId')
export const noteSynced = table('note_synced', 'id')
export const notePeople = table('note_people', 'id')
export const noteSettings = table('note_settings', 'key')

/* --------------------------------- Ask Sensei chats --------------------------------- */

export const noteChats = table('note_chats', 'id')
export const noteChatMessages = table('note_chat_messages', 'id', 'chatId')
export const noteWidgetChats = table('note_widget_chats', 'id')
export const terminalSessions = table('terminal_sessions', 'chatId')

/* ------------------------------------ AI ------------------------------------ */

export const skills = table('skills', 'name')
export const usageLogs = table('usage_logs', 'id')

export const memorySemantic = table('memory_semantic', 'id')
export const memoryEpisodes = table('memory_episodes', 'id', 'chatId', 'scope')
export const memoryProcedures = table('memory_procedures', 'id')
export const memorySession = table('memory_session', 'id', 'chatId')
/** Embeddings stay plain (never sealed): searching them needs the numbers. Read through `vector-client.ts`. */
export const memoryVectors = table('memory_vectors', 'key', 'kind')

/* ------------------------------------ apps ------------------------------------ */

/** The password record the vault is opened with: never encrypted, it is what unlocks everything else. */
export const profiles = table('profiles', 'id')
export const sbrowseGrants = table('sbrowse_grants', 'id')

export const s3dDocs = table('s3d_docs', 'id')
export const s3dVersions = table('s3d_versions', 'id', 'docId')
export const s3dFiles = table('s3d_files', 'id', 'docId')
export const s3dChats = table('s3d_chats', 'id', 'docId')
export const s3dSettings = table('s3d_settings', 'key')

export const sdrawFiles = table('sdraw_files', 'id')
export const sdrawChats = table('sdraw_chats', 'id', 'fileId')
export const sdrawSettings = table('sdraw_settings', 'key')

/** Every store, in the order they are created. */
export const TABLES: readonly Table[] = [
  notePages,
  noteDatabases,
  noteViews,
  noteSynced,
  notePeople,
  noteSettings,
  noteChats,
  noteChatMessages,
  noteWidgetChats,
  terminalSessions,
  skills,
  usageLogs,
  memorySemantic,
  memoryEpisodes,
  memoryProcedures,
  memorySession,
  memoryVectors,
  profiles,
  sbrowseGrants,
  s3dDocs,
  s3dVersions,
  s3dFiles,
  s3dChats,
  s3dSettings,
  sdrawFiles,
  sdrawChats,
  sdrawSettings,
]
