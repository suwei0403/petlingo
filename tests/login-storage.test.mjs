// Run with Node 24 after installing dependencies: node --test tests/login-storage.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { accountKey, getState, openAccount, setState } from '../src/store.ts'

const data = new Map()
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
}})
const changeCity = city => setState(s => ({ ...s, settings: { ...s.settings, city } }))

test('guest, anonymous and Google sessions have separate browser records', () => {
  data.clear()
  openAccount()
  changeCity('guest')
  openAccount('anon-1')
  assert.equal(getState().settings.city, '高雄')
  changeCity('anonymous')
  const anonKey = accountKey('petlingo.shares')
  openAccount('google-1')
  assert.notEqual(accountKey('petlingo.shares'), anonKey)
  assert.equal(getState().settings.city, '高雄')
  changeCity('google')
  openAccount('anon-1')
  assert.equal(getState().settings.city, 'anonymous')
  openAccount()
  assert.equal(getState().settings.city, 'guest')
  openAccount('google-1')
  assert.equal(getState().settings.city, 'google')
})

test('existing synchronized records stay with the previous owner', () => {
  data.clear()
  data.set('petlingo.sync', JSON.stringify({ uid: 'owner', shadow: {} }))
  data.set('petlingo.v1', JSON.stringify({ activePet: 'existing' }))
  for (const uid of [undefined, 'anonymous', 'other']) {
    openAccount(uid)
    assert.equal(getState().activePet, '')
    changeCity('test')
  }
  openAccount('owner')
  assert.equal(getState().activePet, 'existing')
  assert.equal(accountKey('petlingo.sync'), 'petlingo.sync')
})

test('a broken sync marker keeps unowned data isolated', () => {
  data.clear()
  data.set('petlingo.sync', '{')
  data.set('petlingo.v1', JSON.stringify({ activePet: 'keep' }))
  for (const uid of [undefined, 'new']) {
    openAccount(uid)
    assert.equal(getState().activePet, '')
  }
  assert.equal(JSON.parse(data.get('petlingo.v1')).activePet, 'keep')
})
