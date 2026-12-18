import { TABLES, type Table } from './schema'

/** Raise this whenever `TABLES` gains a store or an index. The upgrade below only ever adds. */
const DB_VERSION = 1
const DB_NAME = 'sensei-storage'

/** Passed to the steps of `transaction`; stores accept it where they accept "run in this group". */
export interface Executor {
  readonly transaction: true
}
const EXECUTOR: Executor = { transaction: true }

/** Settles with an IndexedDB request's result. */
export function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result)
    source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'))
  })
}

/** Settles once a transaction has committed. */
export function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

function upgrade(db: IDBDatabase, tx: IDBTransaction) {
  for (const table of TABLES) {
    const store = db.objectStoreNames.contains(table.name)
      ? tx.objectStore(table.name)
      : db.createObjectStore(table.name, { keyPath: table.key })
    for (const column of table.indexes) if (!store.indexNames.contains(column)) store.createIndex(column, column)
  }
}

let opening: Promise<IDBDatabase> | null = null

/** The database, opened on first use. Tests without IndexedDB get the error here, not at import. */
export function getDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is not available in this browser.'))
    const opened = indexedDB.open(DB_NAME, DB_VERSION)
    opened.onupgradeneeded = () => upgrade(opened.result, opened.transaction!)
    opened.onblocked = () => console.warn('[sensei-db] another tab is holding an older version open')
    opened.onerror = () => reject(opened.error ?? new Error('Could not open the database'))
    opened.onsuccess = () => {
      const db = opened.result
      // A newer version of the app in another tab needs to upgrade: step aside, and reopen on next use.
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      db.onclose = () => {
        opening = null
      }
      resolve(db)
    }
  }).catch((error) => {
    opening = null
    throw error
  })
  return opening
}

/** An object store of an opened database, for one operation. */
export async function objectStore(table: Table, mode: IDBTransactionMode) {
  const db = await getDb()
  return db.transaction(table.name, mode).objectStore(table.name)
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Runs read-then-write steps one group at a time, in this tab and (where the browser has Web Locks) across tabs, so two
 * of them cannot interleave their reads and writes. IndexedDB itself cannot hold one transaction open across the
 * vault's asynchronous encryption, so each store operation is atomic and the group is serialised, not rolled back.
 * Do not start another `transaction` inside one.
 */
export function transaction<T>(run: (tx: Executor) => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  const task = locks ? () => locks.request('sensei-db', () => run(EXECUTOR)) : () => run(EXECUTOR)
  const result = queue.then(task, task)
  queue = result.catch(() => undefined)
  return result
}
