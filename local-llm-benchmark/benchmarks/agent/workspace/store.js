// 内存存储，方法名已统一为 set/get/delete
const data = new Map()
module.exports = {
  set(k, v) { data.set(k, v) },
  get(k) { return data.get(k) },
  delete(k) { data.delete(k) },
}
