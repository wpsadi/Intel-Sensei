import { EMBEDDING_DIMENSIONS } from '@/constants/ai'
import { committed, getDb, request } from '@/db/client'
import { memoryVectors } from '@/db/schema'

import type { VectorKind, VectorRecord } from '../types'

type Kind = VectorKind

/**
 * Check a vector before it is stored or searched: a wrong size, a NaN or a zero vector makes cosine scores
 * undefined, and is better refused here than found as a strange ranking later.
 */
function check(vector: Float32Array) {
  if (vector.length !== EMBEDDING_DIMENSIONS)
    throw new Error(`Embedding has ${vector.length} dimensions; expected ${EMBEDDING_DIMENSIONS}.`)
  let norm = 0
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('Embedding contains a non-finite value.')
    norm += value * value
  }
  if (!Number.isFinite(norm)) throw new Error('Embedding norm is not finite.')
  if (norm === 0) throw new Error('Embedding cannot be the zero vector.')
  return Math.sqrt(norm)
}

/** Cosine similarity of two vectors of the same size, clamped against floating point drift. */
function cosine(a: Float32Array, normA: number, b: Float32Array) {
  if (a.length !== b.length) return -1
  let dot = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normB += b[i] * b[i]
  }
  const score = dot / (normA * Math.sqrt(normB))
  return Number.isFinite(score) ? Math.max(-1, Math.min(1, score)) : -1
}

const store = async (mode: IDBTransactionMode) => {
  const tx = (await getDb()).transaction(memoryVectors.name, mode)
  return { tx, store: tx.objectStore(memoryVectors.name) }
}

/** Search over the saved embeddings: each is compared with the query by cosine similarity, in the browser. */
export const vectorIndex = {
  /** Saves a vector, replacing the one the item had. */
  async upsert(kind: Kind, refId: string, vector: Float32Array) {
    check(vector)
    const { tx, store: vectors } = await store('readwrite')
    vectors.put({ key: `${kind}:${refId}`, kind, refId, vector: vector.slice() } satisfies VectorRecord)
    await committed(tx)
  },

  async remove(kind: Kind, refId: string) {
    const { tx, store: vectors } = await store('readwrite')
    vectors.delete(`${kind}:${refId}`)
    await committed(tx)
  },

  /** Whether an item already has a stored embedding. Useful for lazy backfills: vectors survive reloads. */
  async has(kind: Kind, refId: string) {
    const { store: vectors } = await store('readonly')
    return (await request(vectors.count(`${kind}:${refId}`))) > 0
  },

  /**
   * The nearest ids to the vector, best first. `score` is cosine similarity: 1 is identical and 0 is orthogonal.
   * `offset` lets scoped callers page through the global index when early rows belong to another scope.
   */
  async search(kind: Kind, vector: Float32Array, k = 10, offset = 0): Promise<{ refId: string; score: number }[]> {
    const norm = check(vector)
    const count = Number.isFinite(k) ? Math.max(0, Math.floor(k)) : 0
    const skip = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
    if (!count) return []
    const { store: vectors } = await store('readonly')
    const records = (await request(vectors.index('kind').getAll(IDBKeyRange.only(kind)))) as VectorRecord[]
    return records
      .map((record) => ({ refId: record.refId, score: cosine(vector, norm, record.vector) }))
      .sort((a, b) => b.score - a.score || (a.refId < b.refId ? -1 : 1))
      .slice(skip, skip + count)
  },

  async size(kind: Kind) {
    const { store: vectors } = await store('readonly')
    return request(vectors.index('kind').count(IDBKeyRange.only(kind)))
  },

  /** Every stored embedding, for backups. */
  async all(): Promise<VectorRecord[]> {
    const { store: vectors } = await store('readonly')
    return (await request(vectors.getAll())) as VectorRecord[]
  },

  /** Saves embeddings from a backup, replacing any with the same key. Records of the wrong size are skipped. */
  async putMany(records: VectorRecord[]) {
    const valid = records.filter((record) => record.vector?.length === EMBEDDING_DIMENSIONS)
    if (!valid.length) return
    const { tx, store: vectors } = await store('readwrite')
    for (const record of valid) {
      vectors.put({ key: `${record.kind}:${record.refId}`, kind: record.kind, refId: record.refId, vector: record.vector.slice() })
    }
    await committed(tx)
  },
}
