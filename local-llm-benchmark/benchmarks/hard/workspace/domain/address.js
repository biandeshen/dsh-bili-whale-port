const db = require('../lib/db.js')

async function findAddress(id) {
  const rows = await db.query('SELECT * FROM addresses WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findAddress }
