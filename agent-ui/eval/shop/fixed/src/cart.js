// The cart of the signed-in customer.
const { db } = require('./store');
const config = require('./config');
const discounts = require('./discounts');

const r2 = (x) => Math.round(x * 100) / 100;
const cartOf = (user) => { if (!db.carts.has(user.id)) db.carts.set(user.id, { items: [], codes: [] }); return db.carts.get(user.id); };

function view(user) {
  const cart = cartOf(user);
  const items = cart.items.map((i) => { const p = db.products.find((x) => x.id === i.productId); return { productId: p.id, name: p.name, price: p.price, quantity: i.quantity, lineTotal: r2(p.price * i.quantity) }; });
  const subtotal = r2(items.reduce((s, i) => s + i.lineTotal, 0));
  const shipping = !items.length || subtotal >= config.FREE_SHIPPING_FROM ? 0 : config.SHIPPING_FEE;
  const discount = r2(cart.codes.reduce((s, c) => s + discounts.amountOf(discounts.find(c), subtotal, shipping), 0));
  return { items, subtotal, codes: cart.codes.slice(), discount, shipping, total: r2(subtotal - discount + shipping) };
}

function addItem(user, b) {
  const { productId, quantity } = b || {};
  const p = db.products.find((x) => x.id === productId);
  if (!p) return { status: 404, body: { error: 'Product not found' } };
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return { status: 400, body: { error: 'quantity must be a whole number from 1 to 99' } };
  const cart = cartOf(user);
  const line = cart.items.find((i) => i.productId === productId);
  if (line) line.quantity = Math.min(99, line.quantity + quantity); else cart.items.push({ productId, quantity });
  return { status: 200, body: view(user) };
}

function removeItem(user, productId) {
  const cart = cartOf(user);
  const before = cart.items.length;
  cart.items = cart.items.filter((i) => String(i.productId) !== String(productId));
  if (cart.items.length === before) return { status: 404, body: { error: 'This product is not in the cart' } };
  return { status: 200, body: view(user) };
}

function applyCode(user, b) {
  const code = String((b || {}).code || '').trim();
  const def = discounts.find(code);
  if (!def) return { status: 404, body: { error: 'Unknown code' } };
  if (!discounts.isValid(def)) return { status: 422, body: { error: 'Code expired' } };
  if (view(user).subtotal < def.minSubtotal) return { status: 422, body: { error: 'Order too small for this code' } };
  cartOf(user).codes = [discounts.key(code)]; // one code per cart: a second replaces the first
  return { status: 200, body: view(user) };
}

module.exports = { view, addItem, removeItem, applyCode, cartOf, r2 };
