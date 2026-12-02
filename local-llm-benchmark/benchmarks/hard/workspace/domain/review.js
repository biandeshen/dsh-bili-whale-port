const db = require('../lib/db.js')

async function findReview(id) {
  const rows = await db.query('SELECT * FROM reviews WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findReview }
