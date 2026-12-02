const db = require('../lib/db.js')

async function findCart(id) {
  const rows = await db.query('SELECT * FROM carts WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findCart }
