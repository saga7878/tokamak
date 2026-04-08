import { describe, it, expect } from 'vitest'
import { djb2Hash, hashObject } from '../src/utils/hash.js'

describe('djb2Hash', () => {
  it('returns a number', () => {
    expect(typeof djb2Hash('hello')).toBe('number')
  })

  it('returns consistent hash for same input', () => {
    expect(djb2Hash('hello world')).toBe(djb2Hash('hello world'))
  })

  it('returns different hash for different inputs', () => {
    expect(djb2Hash('aaa')).not.toBe(djb2Hash('bbb'))
  })

  it('returns 5381 (initial value) for empty string', () => {
    // djb2 starts at 5381, with no chars processed: hash = 5381
    expect(djb2Hash('')).toBe(5381)
  })

  it('returns a 32-bit unsigned integer (>= 0)', () => {
    const h = djb2Hash('test string with various chars !@#$%')
    expect(h).toBeGreaterThanOrEqual(0)
    expect(h).toBeLessThanOrEqual(0xFFFFFFFF)
  })

  it('handles unicode characters', () => {
    const h1 = djb2Hash('你好')
    const h2 = djb2Hash('你好')
    expect(h1).toBe(h2)
  })

  it('single character hash is deterministic', () => {
    expect(djb2Hash('a')).toBe(djb2Hash('a'))
  })
})

describe('hashObject', () => {
  it('returns consistent hash for same object', () => {
    const obj = { key: 'value', num: 42 }
    expect(hashObject(obj)).toBe(hashObject(obj))
  })

  it('returns different hashes for different objects', () => {
    expect(hashObject({ a: 1 })).not.toBe(hashObject({ b: 1 }))
  })

  it('handles null', () => {
    expect(typeof hashObject(null)).toBe('number')
  })

  it('handles arrays', () => {
    expect(hashObject([1, 2, 3])).toBe(hashObject([1, 2, 3]))
  })

  it('handles nested objects', () => {
    const obj = { a: { b: { c: 'deep' } } }
    expect(hashObject(obj)).toBe(hashObject({ a: { b: { c: 'deep' } } }))
  })

  it('handles empty object', () => {
    expect(typeof hashObject({})).toBe('number')
  })

  it('handles numbers', () => {
    expect(hashObject(42)).toBe(hashObject(42))
  })
})
