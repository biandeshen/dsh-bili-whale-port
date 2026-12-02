const db = require('../lib/db.js')

async function findOrder(id) {
  const rows = await db.query('SELECT * FROM orders WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findOrder }
