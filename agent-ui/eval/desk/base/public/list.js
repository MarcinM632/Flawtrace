// The list of requests and the form for a new one.
async function listPage() {
  const me = session().user;
  $('#view').innerHTML = `<h1>Requests</h1><div id="list"></div>${me.role === 'finance' ? '' : `
    <h2>New request</h2><form id="new"><label>What <input id="title" maxlength="80"></label><label>Amount, EUR <input id="amount" inputmode="decimal"></label>
    <button>Send request</button><p id="msg" class="error" role="alert"></p></form>`}`;
  const show = async () => {
    const r = await call('GET', '/api/requests');
    if (!$('#list')) return;
    if (!r.ok) return problem('#list', r);
    $('#list').innerHTML = table(r.data.items);
  };
  if ($('#new')) $('#new').onsubmit = async (e) => {
    e.preventDefault();
    const r = await call('POST', '/api/requests', { title: $('#title').value, amount: Number($('#amount').value.trim().replace(',', '.') || NaN) });
    if (!r.ok) return problem('#msg', r);
    listPage();
  };
  await show();
}
