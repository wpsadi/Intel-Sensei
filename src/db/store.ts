import { type Executor, committed, getDb, request } from './client'
import type { Table } from './schema'
import { open, seal } from './seal'

type Columns = Record<string, unknown>
/** A plain column value a query can compare: records without the column match `null`. */
export type ColumnValue = string | number | null
/** Conditions a record must all meet, by column: `{ chatId: 'a' }`. */
export type Where = Record<string, ColumnValue>

interface StoreOptions<T> {
  /** The value of every plain column (parents, sort fields) for a record: the ones queries filter and sort on. */
  columns?: (value: T) => Columns
  /** Records of a table that is never encrypted (the password record that unlocks everything else). */
  plain?: boolean
}

interface Query {
  where?: Where
  orderBy?: { column: string; direction?: 'asc' | 'desc' }
  limit?: number
}

interface Row {
  data: unknown
  [column: string]: unknown
}

const compare = (a: unknown, b: unknown) => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1)

/** A table of records. Rows hold what queries need as columns and the whole record in `data`, sealed by the vault. */
export function recordStore<T extends object>(table: Table, options: StoreOptions<T> = {}) {
  const rowOf = async (value: T): Promise<Row> => ({
    [table.key]: (value as Record<string, unknown>)[table.key],
    ...options.columns?.(value),
    data: options.plain ? JSON.parse(JSON.stringify(value)) : await seal(value),
  })
  const read = (rows: Row[]) => Promise.all(rows.map((row) => (options.plain ? (row.data as T) : open<T>(row.data))))

  /** Rows meeting the conditions: an index narrows the search where the table has one for a condition. */
  async function rowsWhere(where: Where = {}): Promise<Row[]> {
    const db = await getDb()
    const store = db.transaction(table.name, 'readonly').objectStore(table.name)
    const conditions = Object.entries(where)
    const indexed = conditions.find(([column, value]) => value !== null && table.indexes.includes(column))
    const rows = (await request(indexed ? store.index(indexed[0]).getAll(IDBKeyRange.only(indexed[1])) : store.getAll())) as Row[]
    const rest = conditions.filter((condition) => condition !== indexed)
    return rest.length ? rows.filter((row) => rest.every(([column, value]) => (row[column] ?? null) === value)) : rows
  }

  async function write(rows: Row[], removals: unknown[] = []) {
    if (!rows.length && !removals.length) return
    const db = await getDb()
    const tx = db.transaction(table.name, 'readwrite')
    const store = tx.objectStore(table.name)
    for (const row of rows) store.put(row)
    for (const key of removals) store.delete(key as IDBValidKey)
    await committed(tx)
  }

  // Stores take an executor only so a group of steps can be passed along; each step is atomic on its own.
  return {
    table,

    async get(key: string, _ex?: Executor): Promise<T | undefined> {
      const store = (await getDb()).transaction(table.name, 'readonly').objectStore(table.name)
      const row = (await request(store.get(key))) as Row | undefined
      return row ? (await read([row]))[0] : undefined
    },

    /** Records matching the conditions, ordered as asked; every record when there are none. */
    async list(query: Query = {}, _ex?: Executor): Promise<T[]> {
      let rows = await rowsWhere(query.where)
      if (query.orderBy) {
        const { column, direction = 'asc' } = query.orderBy
        const sign = direction === 'desc' ? -1 : 1
        rows = rows.toSorted((a, b) => sign * compare(a[column], b[column]))
      }
      if (query.limit !== undefined) rows = rows.slice(0, Math.max(0, query.limit))
      return read(rows)
    },

    async keys(where?: Where, _ex?: Executor): Promise<string[]> {
      return (await rowsWhere(where)).map((row) => row[table.key] as string)
    },

    async count(where?: Where): Promise<number> {
      return (await rowsWhere(where)).length
    },

    /** Inserts or replaces a record. */
    async put(value: T, _ex?: Executor) {
      await write([await rowOf(value)])
    },

    /** Inserts or replaces many records in one go. */
    async putMany(values: T[]) {
      await write(await Promise.all(values.map(rowOf)))
    },

    async remove(key: string, _ex?: Executor) {
      await write([], [key])
    },

    async removeWhere(where: Where, _ex?: Executor) {
      await write([], await this.keys(where))
    },

    async clear(_ex?: Executor) {
      const tx = (await getDb()).transaction(table.name, 'readwrite')
      tx.objectStore(table.name).clear()
      await committed(tx)
    },

    /** Rewrites every record in the vault's current mode. */
    async reseal() {
      await this.putMany(await this.list())
    },
  }
}

export type RecordStore<T extends object> = ReturnType<typeof recordStore<T>>
