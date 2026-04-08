/**
 * djb2 哈希函数，用于快速检测内容变化。
 * 非加密用途，仅用于缓存命中率检测。
 */
export function djb2Hash(str: string): number {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ (str.charCodeAt(i) ?? 0)
    hash = hash >>> 0 // 保持 32 位无符号整数
  }
  return hash
}

/** 对任意 JSON 可序列化对象计算哈希 */
export function hashObject(obj: unknown): number {
  return djb2Hash(JSON.stringify(obj))
}
