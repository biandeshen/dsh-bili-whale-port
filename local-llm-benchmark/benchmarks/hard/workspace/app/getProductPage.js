const { findProduct } = require('../domain/Product.js')

async function render(id) {
  const data = await findProduct(id)
  return { data }
}

module.exports = { render }
