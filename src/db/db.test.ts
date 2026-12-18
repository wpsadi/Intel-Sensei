import { describe, expect, it } from 'vitest'

import { episodicMemory } from '@/ai/memory/episodic/episodic'
import { memoryPrompt } from '@/ai/memory/prompt'
import { vectorIndex } from '@/ai/memory/vector/vector-client'
import { chatsRepo } from '@/features/ask-sensei/db/chats.repo'
import { pagesRepo } from '@/features/note/db/repo'
import { pagesStore } from '@/features/note/db/stores'
import { COLLECTIONS } from '@/features/vault/migrate'
import { vault } from '@/features/vault/vault'

import { getDb, transaction } from './client'
import { TABLES } from './schema'

const unit = (index: number, size = 768) => Float32Array.from({ length: size }, (_, i) => (i === index ? 1 : 0))

describe('IndexedDB storage', () => {
  it('creates every object store with its indexes', async () => {
    const db = await getDb()
    for (const table of TABLES) {
      expect(db.objectStoreNames.contains(table.name)).toBe(true)
      const store = db.transaction(table.name).objectStore(table.name)
      expect(store.keyPath).toBe(table.key)
      for (const column of table.indexes) expect(store.indexNames.contains(column)).toBe(true)
    }
  })

  it('stores pages and queries children by their parent column', async () => {
    const root = await pagesRepo.create({ parentId: null, parentType: 'workspace', title: 'Root' })
    const a = await pagesRepo.create({ parentId: root.id, parentType: 'page', title: 'A', order: 2 })
    const b = await pagesRepo.create({ parentId: root.id, parentType: 'page', title: 'B', order: 1 })
    expect((await pagesRepo.children(root.id)).map((p) => p.title)).toEqual(['B', 'A'])
    expect(await pagesRepo.get(a.id)).toMatchObject({ title: 'A' })
    await pagesRepo.setTrashed(root.id, true)
    expect((await pagesRepo.get(b.id))?.trashed).toBe(true)
    await pagesRepo.destroy(root.id)
    expect(await pagesRepo.get(a.id)).toBeUndefined()
    expect(await pagesRepo.get(root.id)).toBeUndefined()
  })

  it('orders, limits and counts records', async () => {
    const first = await chatsRepo.create('First')
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = await chatsRepo.create('Second')
    const ids = (await chatsRepo.list()).map((chat) => chat.id)
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id))
    await chatsRepo.append(first.id, 'user', 'hi')
    await chatsRepo.append(first.id, 'assistant', 'hello')
    expect((await chatsRepo.messages(first.id)).map((m) => m.content)).toEqual(['hi', 'hello'])
    expect((await chatsRepo.list())[0].id).toBe(first.id)
  })

  it('refuses to append to a missing chat and removes a chat with its messages', async () => {
    const chat = await chatsRepo.create('Hello')
    await expect(chatsRepo.append('missing', 'user', 'x')).rejects.toThrow('does not exist')
    await chatsRepo.append(chat.id, 'user', 'hi')
    await chatsRepo.remove(chat.id)
    expect(await chatsRepo.messages(chat.id)).toEqual([])
  })

  it('runs groups of steps one after another', async () => {
    const page = await pagesRepo.create({ parentId: null, parentType: 'workspace', title: '0' })
    await Promise.all(
      Array.from({ length: 10 }, () =>
        transaction(async () => {
          const current = (await pagesStore.get(page.id))!
          await pagesStore.put({ ...current, title: String(Number(current.title) + 1) })
        }),
      ),
    )
    expect((await pagesStore.get(page.id))?.title).toBe('10')
  })

  it('encrypts a record when the vault is encrypting and reads it back', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
    vault.set({ key, encrypting: true })
    try {
      const page = await pagesRepo.create({ parentId: null, parentType: 'workspace', title: 'Secret title' })
      const db = await getDb()
      const row = await new Promise<{ data: unknown }>((resolve, reject) => {
        const get = db.transaction('note_pages').objectStore('note_pages').get(page.id)
        get.onsuccess = () => resolve(get.result)
        get.onerror = () => reject(get.error)
      })
      expect(JSON.stringify(row.data)).not.toContain('Secret title')
      expect(row.data).toHaveProperty('__enc')
      expect((await pagesStore.get(page.id))?.title).toBe('Secret title')
      // Switching encryption off rewrites what was sealed as plain records.
      vault.set({ key, encrypting: false })
      await pagesStore.reseal()
      vault.set({ key: null, encrypting: false })
      expect((await pagesStore.get(page.id))?.title).toBe('Secret title')
    } finally {
      vault.set({ key: null, encrypting: false })
    }
  })

  it('finds the nearest embeddings by cosine similarity', async () => {
    await vectorIndex.upsert('semantic', 'near', unit(0))
    await vectorIndex.upsert('semantic', 'far', unit(5))
    await vectorIndex.upsert('episodic', 'other-kind', unit(0))
    const hits = await vectorIndex.search('semantic', unit(0), 5)
    expect(hits.map((hit) => hit.refId)).toEqual(['near', 'far'])
    expect(hits[0].score).toBeCloseTo(1)
    expect(hits[1].score).toBeCloseTo(0)
    expect((await vectorIndex.search('semantic', unit(0), 1, 1)).map((hit) => hit.refId)).toEqual(['far'])
    expect(await vectorIndex.size('semantic')).toBe(2)
    expect(await vectorIndex.has('semantic', 'near')).toBe(true)
    expect(await vectorIndex.has('semantic', 'missing')).toBe(false)
    await vectorIndex.remove('semantic', 'far')
    expect(await vectorIndex.size('semantic')).toBe(1)
  })

  it('ranks by angle, not by length', async () => {
    const scaled = unit(1).map((value) => value * 7)
    await vectorIndex.upsert('procedural', 'scaled', scaled)
    await vectorIndex.upsert('procedural', 'other', unit(2))
    const hits = await vectorIndex.search('procedural', unit(1), 2)
    expect(hits[0]).toMatchObject({ refId: 'scaled' })
    expect(hits[0].score).toBeCloseTo(1)
  })

  it('rejects vectors that cannot produce a cosine similarity', async () => {
    await expect(vectorIndex.upsert('semantic', 'wrong-size', new Float32Array(3))).rejects.toThrow('dimensions')
    await expect(vectorIndex.upsert('semantic', 'zero', new Float32Array(768))).rejects.toThrow('zero vector')
    const invalid = unit(0)
    invalid[1] = Number.NaN
    await expect(vectorIndex.search('semantic', invalid)).rejects.toThrow('non-finite')
  })

  it('counts memory in the overview', async () => {
    await episodicMemory.append({ chatId: 'overview-chat', role: 'user', content: 'a short note' } as never)
    expect(await memoryPrompt({ chatId: 'other-chat' })).toContain('Episodes from other chats you can search')
  })

  it('backs up and restores embeddings through the collections', async () => {
    const vectors = COLLECTIONS.find((c) => c.database === 'sensei-memory' && c.name === 'vectors')!
    await vectorIndex.upsert('capability', 'backup', unit(3))
    const saved = (await vectors.list()) as { key: string; vector: Float32Array }[]
    expect(saved.find((record) => record.key === 'capability:backup')?.vector).toBeInstanceOf(Float32Array)
    await vectorIndex.remove('capability', 'backup')
    for (const record of saved) await vectors.put(record as never)
    expect(await vectorIndex.has('capability', 'backup')).toBe(true)
  })
})
