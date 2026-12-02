const { findUser } = require('../domain/User.js')

async function render(id) {
  const data = await findUser(id)
  return { data }
}

module.exports = { render }
