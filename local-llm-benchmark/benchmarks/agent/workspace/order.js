const store = require('./store.js')
function saveOrder(o) { store.set(o.id, o) }
function removeOrder(id) { store.delete(id) }
module.exports = { saveOrder, removeOrder }
