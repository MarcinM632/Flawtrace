// The list of requests, with a filter by status and the total of what is shown, and the form for a new request.
async function listPage() {
  const me = session().user, here = location.hash;
  const chosen = new URLSearchParams(location.hash.split('?')[1] || '').get('status') || '';
  $('#view').innerHTML = `<h1>Requests</h1><label>Status <select id="status"><option value="">All</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === chosen ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <p id="total" role="status"></p><div id="list"></div>${me.role === 'finance' ? '' : `
    <h2>New request</h2><form id="new"><label>What <input id="title" maxlength="80"></label><label>Amount, EUR <input id="amount" inputmode="decimal"></label>
    <button>Send request</button><p id="msg" class="error" role="alert"></p></form>`}`;
  $('#status').onchange = () => { location.hash = $('#status').value ? '#/?status=' + $('#status').value : '#/'; };
  if ($('#new')) $('#new').onsubmit = async (e) => {
    e.preventDefault();
    const r = await call('POST', '/api/requests', { title: $('#title').value, amount: Number($('#amount').value.trim().replace(',', '.') || NaN) });
    if (!r.ok) return problem('#msg', r);
    listPage();
  };
  const r = await call('GET', '/api/requests' + (chosen ? '?status=' + encodeURIComponent(chosen) : ''));
  if (location.hash !== here) return; // another choice was made meanwhile
  if (!r.ok) return problem('#list', r);
  $('#total').textContent = r.data.count ? `${r.data.count} ${r.data.count === 1 ? 'request' : 'requests'}, ${money(r.data.totalAmount)} in total` : '';
  $('#list').innerHTML = r.data.count ? table(r.data.items) : '<p>No requests</p>';
}
