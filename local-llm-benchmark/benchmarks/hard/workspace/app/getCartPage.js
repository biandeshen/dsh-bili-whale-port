const { findCart } = require('../domain/Cart.js')

async function render(id) {
  const data = await findCart(id)
  return { data }
}

module.exports = { render }
