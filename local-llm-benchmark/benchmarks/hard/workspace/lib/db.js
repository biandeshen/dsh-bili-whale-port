// 当前是回调风格，需要改成返回 Promise
async function query(sql, params) {
  await new Promise((resolve, reject) => {
    setTimeout(() => {
      if (sql.includes('INVALID')) return reject(new Error('bad sql'))
      resolve([{ id: 1, sql }])
    }, 0)
  })
}

module.exports = { query }
