const db = require('../lib/db.js')

async function findProduct(id) {
  const rows = await db.query('SELECT * FROM products WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findProduct }
