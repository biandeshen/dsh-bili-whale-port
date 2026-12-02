const db = require('../lib/db.js')

async function findPayment(id) {
  const rows = await db.query('SELECT * FROM payments WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findPayment }
