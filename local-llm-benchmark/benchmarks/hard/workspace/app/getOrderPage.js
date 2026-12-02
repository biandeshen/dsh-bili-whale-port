const { findOrder } = require('../domain/Order.js')

async function render(id) {
  const data = await findOrder(id)
  return { data }
}

module.exports = { render }
