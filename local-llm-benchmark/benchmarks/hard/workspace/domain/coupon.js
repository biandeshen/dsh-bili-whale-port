const db = require('../lib/db.js')

async function findCoupon(id) {
  const rows = await db.query('SELECT * FROM coupons WHERE id = ?', [id])
  return rows[0]
}

module.exports = { findCoupon }
