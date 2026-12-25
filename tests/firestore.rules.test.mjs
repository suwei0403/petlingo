import { readFileSync } from 'node:fs'
import { before, after, test } from 'node:test'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, Timestamp } from 'firebase/firestore'

let env
const projectId = 'demo-petlingo'
const owner = () => env.authenticatedContext('alice').firestore()
const other = () => env.authenticatedContext('bob').firestore()
const anonymous = () => env.unauthenticatedContext().firestore()
const item = (db, id) => doc(db, 'users', 'alice', 'items', id)
const legacy = db => doc(db, 'users', 'alice', 'petlingo', 'current')

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: { host: '127.0.0.1', port: 8080, rules: readFileSync('firestore.rules', 'utf8') },
  })
})
after(async () => { if (env) await env.cleanup() })

test('owner can write and list current items with server timestamps', async () => {
  const db = owner()
  await assertSucceeds(setDoc(item(db, 'value'), { j: '{"name":"test"}', t: serverTimestamp(), by: 'test-node' }))
  await assertSucceeds(getDoc(item(db, 'value')))
  await assertSucceeds(getDocs(collection(db, 'users', 'alice', 'items')))
  await assertSucceeds(setDoc(item(db, 'value'), { del: true, t: serverTimestamp(), by: 'test-node' }))
})
test('foreign and anonymous reads and writes are denied', async () => {
  for (const db of [other(), anonymous()]) {
    await assertFails(getDoc(item(db, 'value')))
    await assertFails(getDocs(collection(db, 'users', 'alice', 'items')))
    await assertFails(setDoc(item(db, 'foreign'), { j: '{}', t: serverTimestamp(), by: 'test' }))
  }
})
test('malformed items and physical deletion are denied', async () => {
  const db = owner()
  await assertFails(setDoc(item(db, 'missing'), { j: '{}' }))
  await assertFails(setDoc(item(db, 'extra'), { j: '{}', t: serverTimestamp(), by: 'test', extra: true }))
  await assertFails(setDoc(item(db, 'mixed'), { j: '{}', del: true, t: serverTimestamp(), by: 'test' }))
  await assertFails(setDoc(item(db, 'false'), { del: false, t: serverTimestamp(), by: 'test' }))
  await assertFails(setDoc(item(db, 'time'), { j: '{}', t: Timestamp.fromMillis(0), by: 'test' }))
  await assertFails(deleteDoc(item(db, 'value')))
})
test('legacy contract is retained', async () => {
  const db = owner()
  await assertSucceeds(setDoc(legacy(db), { payload: '{}', updatedAt: serverTimestamp() }))
  await assertSucceeds(getDoc(legacy(db)))
  await assertFails(getDoc(legacy(other())))
  await assertFails(setDoc(legacy(db), { payload: '{}', updatedAt: serverTimestamp(), extra: true }))
})
