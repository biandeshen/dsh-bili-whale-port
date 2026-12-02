const store = require('./store.js')
function saveUser(u) { store.set(u.id, u) }
function loadUser(id) { return store.get(id) }
module.exports = { saveUser, loadUser }
