/**
 * 本地模型上下文预算：按 GGUF 元数据算 KV 缓存，给出这块卡还能塞下多少 token。
 *
 * 为什么要有这个（2026-11-21 主人反问"128 或 64k 总是可能的"）：
 * 我上一轮把 `maxTokens` 从 500000 直接砍到 12000，理由是"本地模型吃不下那么大的窗口"。
 * 那是猜的，而且猜错了一个数量级——实测 160k 全在显存里，预填充 1800 tok/s。
 *
 * **教训**：上下文能开多大不是拍脑袋，是显存账。账上有三项：
 *   1. 权重（GGUF 文件大小，量化后的字节）
 *   2. KV 缓存 = 每 token 每层 KV 元素 × **全注意力层数** × 字节数
 *   3. 计算缓冲 / CUDA context（经验值，几百 MiB 到 1 GiB 出头）
 *
 * 关键在「全注意力层数」：Qwen3.5 这类混合架构（`full_attention_interval`）里
 * 32 层只有 8 层是全注意力、其余是线性/SSM 层，状态大小与上下文长度**无关**。
 * 把它当 32 层算会高估 4 倍，于是把 160k 误判成"必须 30 GiB"。
 *
 * 这个模块只做算术与读文件头，不碰 LM Studio、不读显存——那两件事在调用方。
 * 本文件给出的是**上限估计**；真值只认实测（scripts/bench-local-context.mjs）。
 */

/**
 * 每 token 的 KV 字节数（只算全注意力层）。
 *
 * @param {object} meta  readGgufFacts() 的结果
 * @param {number} [bytesPerElement] 2 = f16 KV（默认）；1 = q8；0.5 = q4
 */
export function kvBytesPerToken(meta, bytesPerElement = 2) {
  const blocks = Number(meta?.blockCount) || 0
  const interval = Number(meta?.fullAttentionInterval) || 0
  // 没有 full_attention_interval 的是纯注意力模型：每层都是全注意力
  const fullLayers = interval > 0 ? Math.ceil(blocks / interval) : blocks
  const keyLen = Number(meta?.keyLength) || 0
  const valueLen = Number(meta?.valueLength) || 0

  // Gemma 4 这类：head_count_kv 是**逐层数组**（全局层 8 头、滑动窗口层 1 头），
  // 且滑动窗口层每 token 只存最近 window 个位置，代价封顶、不随上下文线性增长。
  // 把它当标量读会得到 NaN，把滑动窗口层按全上下文算会高估——两种都错。
  if (Array.isArray(meta?.headCountKvPerLayer)) {
    const perLayer = meta.headCountKvPerLayer
    const pattern = Array.isArray(meta?.slidingWindowPattern) ? meta.slidingWindowPattern : null
    const window = Number(meta?.slidingWindow) || 0
    const swaKeyLen = Number(meta?.swaKeyLength) || keyLen
    const swaValueLen = Number(meta?.swaValueLength) || valueLen
    let linear = 0       // 每 token 增量（全注意力层）
    let fixed = 0        // 固定开销（滑动窗口层，封顶 window）
    let globalLayers = 0
    let windowLayers = 0
    for (let i = 0; i < Math.min(blocks || perLayer.length, perLayer.length); i++) {
      const heads = Number(perLayer[i]) || 0
      if (heads <= 0) continue
      const isWindow = pattern ? pattern[i] === true : false
      if (isWindow) {
        windowLayers++
        // 窗口层：最多 window 个位置的 KV，超出就滚掉
        fixed += heads * (swaKeyLen + swaValueLen) * Math.min(window || 0, Infinity)
      } else {
        globalLayers++
        linear += heads * (keyLen + valueLen)
      }
    }
    // bytesPerToken 只表达**线性部分**（给 maxContextFor 用）；fixed 单独返回
    return {
      fullLayers: globalLayers,
      windowLayers,
      window,
      elementsPerToken: linear,
      bytesPerToken: linear * bytesPerElement,
      fixedElements: fixed,
      fixedBytes: fixed * bytesPerElement,
      hasSlidingWindow: windowLayers > 0,
    }
  }

  const kvHeads = Number(meta?.headCountKv) || 0
  const elementsPerToken = kvHeads * (keyLen + valueLen) * fullLayers
  return { fullLayers, elementsPerToken, bytesPerToken: elementsPerToken * bytesPerElement }
}

/**
 * 给定权重大小，这块卡上上下文最多能开到多少 token（且仍全在显存里）。
 *
 * @param {object} o
 * @param {number} o.vramBytes      显卡总显存
 * @param {number} o.weightsBytes   权重实际占用（GGUF 文件大小，装载后基本一致）
 * @param {number} o.bytesPerToken  kvBytesPerToken 的结果
 * @param {number} [o.reserveBytes] 计算缓冲 / CUDA context 预留
 * @param {number} [o.alignTo]      向下取整到该倍数（便于读成整数 k）
 *
 * reserve 的默认值 400 MiB 是**实测反推**出来的，不是拍的：
 *   2080Ti 11G 上，160k 上下文加载后 used 10416 MiB、空闲基线 246 MiB，
 *   即模型占 10170 MiB；而权重 5478 + KV 5120 = 10598，两者只差 428 MiB
 *   （含 CUDA context 与共享缓冲）。192k 需要 5478+6144=11622 > 10978 可用，
 *   于是溢出到内存、速度掉 40 倍——这个边界与算式一致。
 * 早先按 1.2 GiB 预留会把 160k 误判成"装不下"，那是保守过头。
 */
export function maxContextFor({ vramBytes, weightsBytes, bytesPerToken, fixedBytes = 0, reserveBytes = 400 * 1024 ** 2, alignTo = 1024 }) {
  // 缺参数就报错，不返回 0：0 看起来像"这卡装不下任何上下文"，
  // 实际是调用方漏传——这类静默失败比抛错难查得多（本文件第一版就踩过）。
  if (!(bytesPerToken > 0)) throw new Error('maxContextFor 需要 bytesPerToken（先跑 kvBytesPerToken）')
  if (!(vramBytes > 0)) throw new Error('maxContextFor 需要 vramBytes')
  if (!(weightsBytes >= 0)) throw new Error('maxContextFor 需要 weightsBytes')
  // fixedBytes：滑动窗口层的封顶开销，与上下文长度无关，先从可用显存里扣掉
  const usable = Math.max(0, vramBytes - weightsBytes - reserveBytes - fixedBytes)
  const raw = Math.floor(usable / bytesPerToken)
  const maxContext = alignTo > 0 ? Math.floor(raw / alignTo) * alignTo : raw
  return { maxContext, kvBudgetBytes: raw * bytesPerToken, usableBytes: usable, fixedBytes }
}

/**
 * 从候选里挑"能全进显存且最大"的档位。
 *
 * 候选必须是**实测跑过**的档位，而不是算出什么就用什么：
 * 算出的上限是估计，机器上没验证过的档位不该直接当默认。
 */
export function pickContext(candidates, cap) {
  if (!Array.isArray(candidates) || candidates.length === 0) throw new Error('pickContext 需要实测档位候选')
  if (!(cap > 0)) throw new Error('pickContext 需要正的 cap（先跑 maxContextFor）')
  const fits = candidates.filter((c) => c <= cap).sort((a, b) => b - a)
  return fits[0] ?? 0
}

/**
 * 解析 GGUF 头部元数据（只读 buffer，不碰张量数据）。
 *
 * 为什么自己解析而不问 LM Studio：`GET /v1/models` 只给 id；
 * `GET /api/v0/models` 给 `max_context_length`（模型**训练**上限，262144）
 * 但不给 KV 形状。而"这块卡能跑到多少"取决于 KV 形状 + 显存，两个都要。
 *
 * **buffer 要覆盖整个元数据区，不是前几 KiB**：tokenizer 词表挂在元数据里，
 * 千问系实测 10.44 MiB（34 个键，最后一个是 tokenizer.chat_template）。
 * 只读 1 MiB 会在中途越界，返回 null——那看起来像"文件坏了"，其实是读少了。
 * 词表本身我们不解析（advance 只跳），但**跳过去也得在 buffer 里**。
 * 调用方用 ggufMetaBufferBytes() 取该读多少。
 *
 * 解析失败返回 null，不抛——调用方按"未知"处理，退回实测。
 */
export function readGgufFacts(buffer) {
  try {
    if (buffer.toString('ascii', 0, 4) !== 'GGUF') return null
    let off = 4
    const u32 = () => { const v = buffer.readUInt32LE(off); off += 4; return v }
    const u64 = () => { const v = Number(buffer.readBigUInt64LE(off)); off += 8; return v }
    const str = (decode = true) => {
      const n = u64()
      const s = decode ? buffer.toString('utf8', off, off + n) : ''
      off += n
      return s
    }
    /** 只跳过、不物化。tokenizer 词表能到 10 MiB，没必要把它建成对象。 */
    const advance = (type) => {
      if (type === 8) return void str(false)
      if (type === 9) {
        const et = u32(); const n = u64()
        for (let i = 0; i < n; i++) advance(et)
        return
      }
      off += { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }[type] ?? 0
    }
    const version = u32()
    u64() // tensorCount（用不到）
    const kvCount = u64()
    const readers = {
      0: () => { const v = buffer.readUInt8(off); off += 1; return v },
      1: () => { const v = buffer.readInt8(off); off += 1; return v },
      2: () => { const v = buffer.readUInt16LE(off); off += 2; return v },
      3: () => { const v = buffer.readInt16LE(off); off += 2; return v },
      4: () => u32(),
      5: () => { const v = buffer.readInt32LE(off); off += 4; return v },
      6: () => { const v = buffer.readFloatLE(off); off += 4; return v },
      7: () => { const v = buffer.readUInt8(off) !== 0; off += 1; return v },
      8: () => str(true),
      9: () => {
        const et = u32(); const n = u64()
        const arr = []
        for (let i = 0; i < n; i++) { const r = readers[et]; if (!r) return arr; arr.push(r()) }
        return arr
      },
      10: () => u64(),
      11: () => { const v = Number(buffer.readBigInt64LE(off)); off += 8; return v },
      12: () => { const v = buffer.readDoubleLE(off); off += 8; return v },
    }
    const kv = {}
    for (let i = 0; i < kvCount; i++) {
      const key = str(true)
      const type = u32()
      // 词表与分词规则对算 KV 没用，而且能占元数据的九成：跳过不解析
      if (key.startsWith('tokenizer.')) { advance(type); continue }
      const reader = readers[type]
      if (!reader) return null
      kv[key] = reader()
    }
    const arch = typeof kv['general.architecture'] === 'string' ? kv['general.architecture'] : ''
    const get = (suffix) => kv[arch ? `${arch}.${suffix}` : suffix]
    const headCountKvRaw = get('attention.head_count_kv')
    // Gemma 4 等架构给的是逐层数组；标量架构给单个数字。两种都保留原貌。
    const headCountKvPerLayer = Array.isArray(headCountKvRaw) ? headCountKvRaw.map(Number) : undefined
    const headCountKv = Array.isArray(headCountKvRaw) ? undefined : Number(headCountKvRaw) || undefined
    const swPatternRaw = get('attention.sliding_window_pattern')
    return {
      version,
      arch,
      name: kv['general.name'],
      fileType: kv['general.file_type'],
      contextLength: Number(get('context_length')) || undefined,
      blockCount: Number(get('block_count')) || undefined,
      embeddingLength: Number(get('embedding_length')) || undefined,
      headCount: Number(get('attention.head_count')) || undefined,
      headCountKv,
      headCountKvPerLayer,
      keyLength: Number(get('attention.key_length')) || undefined,
      valueLength: Number(get('attention.value_length')) || undefined,
      fullAttentionInterval: Number(get('full_attention_interval')) || undefined,
      slidingWindow: Number(get('attention.sliding_window')) || undefined,
      slidingWindowPattern: Array.isArray(swPatternRaw) ? swPatternRaw.map(Boolean) : undefined,
      swaKeyLength: Number(get('attention.key_length_swa')) || undefined,
      swaValueLength: Number(get('attention.value_length_swa')) || undefined,
    }
  } catch {
    return null
  }
}

/**
 * 读 GGUF 元数据该给多大 buffer。
 *
 * 不猜：先读头部拿到键数，再从头顺序推到元数据末尾，返回那个偏移（+ 少量余量）。
 * 词表键用 advance 跳过，全程不解码，所以这一步对 10 MiB 词表也是毫秒级。
 * 失败返回 0，调用方就按"读不了"处理。
 */
export function ggufMetaBufferBytes(filePath, fs) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const head = Buffer.alloc(64 * 1024)
    const n = fs.readSync(fd, head, 0, head.length, 0)
    if (n < 24 || head.toString('ascii', 0, 4) !== 'GGUF') return 0
    let off = 4
    const u32 = () => { const v = head.readUInt32LE(off); off += 4; return v }
    const u64 = () => { const v = Number(head.readBigUInt64LE(off)); off += 8; return v }
    u32(); u64()
    const kvCount = u64()
    // 键数很大时 64 KiB 的头部装不下键表本身，直接给一个宽裕上限
    if (kvCount > 2000) return Math.min(64 * 1024 * 1024, fs.statSync(filePath).size)
    // 顺序推进：需要逐步 readSync，因为元数据可能远超首块的 64 KiB
    const chunk = Buffer.alloc(Math.min(64 * 1024 * 1024, fs.statSync(filePath).size))
    const total = fs.readSync(fd, chunk, 0, chunk.length, 0)
    let p = off
    const r32 = () => { const v = chunk.readUInt32LE(p); p += 4; return v }
    const r64 = () => { const v = Number(chunk.readBigUInt64LE(p)); p += 8; return v }
    const skipStr = () => { const len = r64(); p += len }
    const advance = (type) => {
      if (type === 8) return void skipStr()
      if (type === 9) {
        const et = r32(); const cnt = r64()
        for (let i = 0; i < cnt; i++) advance(et)
        return
      }
      p += { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }[type] ?? 0
    }
    for (let i = 0; i < kvCount; i++) { skipStr(); const t = r32(); advance(t) }
    return Math.min(total, p + 1024)
  } catch {
    return 0
  } finally {
    fs.closeSync(fd)
  }
}
