const db = require('../lib/db.js')

async function findUser(id) {
  const rows = await db.query('SELECT * FROM users WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findUser }
