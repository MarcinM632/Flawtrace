// Demo shop on the Onboarding tab: start it, review its change, test it. The first result before anything is connected.
let DEMO = null, DEMO_T = null;
const $d = (id) => document.getElementById(id);

async function demoLoad() {
  try { DEMO = await api('/api/demo'); } catch (_) { DEMO = null; }
  $d('demoPanel').hidden = !(DEMO && DEMO.available);
  if (DEMO) demoRender();
}
function demoRender() {
  const on = !!DEMO.running;
  // Flawtrace Cloud: one shared shop for everyone (cloud/demo-shop.js). Nothing to start, and no change to review here.
  if (DEMO.shared) {
    $d('demoStart').style.display = 'none'; $d('demoReviewStep').hidden = true;
    const lbl = $d('demoStartLbl'); if (lbl.firstChild && lbl.firstChild.nodeType === 3) lbl.firstChild.nodeValue = 'Open the shop';
    // The help texts are tooltips by now (00-tips.js): change the text of the "?" next to each heading.
    const tip = (el, t) => { const b = el && (el.querySelector('.tip') || (el.nextElementSibling && el.nextElementSibling.matches('.tip') ? el.nextElementSibling : null)); if (b) b.dataset.tip = esc(t); };
    tip($d('demoStartLbl').parentElement, 'One shop shared by everyone trying Flawtrace. It starts from scratch every few hours, so use made-up data only.');
    tip($d('demoPanel').querySelector('.panel-h'), 'A small web shop with real defects, ready to test. See what Flawtrace finds, then connect your own product below.');
  }
  $d('demoStart').textContent = on ? 'Stop' : 'Start';
  $d('demoOpen').hidden = !on;
  if (on) { $d('demoOpen').href = DEMO.url; $d('demoOpen').textContent = 'Open ' + DEMO.url.replace(/\/$/, ''); }
  $d('demoQuick').disabled = !on;
  if (DEMO.reviewId && !$d('demoResult').dataset.id) demoShow(DEMO.reviewId);
  $d('demoSample').textContent = DEMO.sample ? 'Open sample results' : 'Show sample results';
  $d('demoSampleDel').style.display = DEMO.sample ? '' : 'none';
}
/** Sample results: a finished Full test of the shop with no model call (lib/sample-case.js). */
$d('demoSample').onclick = async () => {
  const b = $d('demoSample'); b.disabled = true;
  try {
    const r = await api('/api/demo/sample', { method: 'POST' });
    DEMO = { ...DEMO, sample: true }; demoRender();
    FT.sel = r.id; FT.decisions = {}; FT.docs = null; FT.sig = ''; showTab('fulltest'); await ftRefresh(true);
  } catch (e) { toast(e.message, 'bad'); }
  b.disabled = false;
};
$d('demoSampleDel').onclick = async () => {
  try { await api('/api/demo/sample', { method: 'DELETE' }); DEMO = { ...DEMO, sample: false }; demoRender(); toast('Sample removed.'); } catch (e) { toast(e.message, 'bad'); }
};
$d('demoStart').onclick = async () => {
  const b = $d('demoStart'); b.disabled = true;
  if (!(DEMO && DEMO.running)) b.textContent = 'Starting…';
  try { DEMO = { ...(await api(DEMO && DEMO.running ? '/api/demo/stop' : '/api/demo/start', { method: 'POST' })), sample: !!(DEMO && DEMO.sample) }; demoRender(); } catch (e) { toast(e.message, 'bad'); demoRender(); }
  b.disabled = false;
};
$d('demoReview').onclick = async () => {
  const b = $d('demoReview'); b.disabled = true;
  $d('demoResult').innerHTML = '<div class="chk">Reviewing the added lines…</div>';
  try { DEMO = { ...(await api('/api/demo/review', { method: 'POST' })), sample: !!(DEMO && DEMO.sample) }; demoShow(DEMO.reviewId); } catch (e) { toast(e.message, 'bad'); }
  b.disabled = false;
};
$d('demoQuick').onclick = () => {
  showTab('quicktest');
  const u = $d('qtUrl'); if (u) { u.value = DEMO.url; u.dispatchEvent(new Event('input')); u.focus(); }
};

/** The review result in short: the verdict and the findings by severity, with a link to the full review. */
async function demoShow(id) {
  clearTimeout(DEMO_T);
  const box = $d('demoResult'); box.dataset.id = id;
  let j;
  try { j = await api('/api/cicd/reviews/' + id); } catch (e) { box.innerHTML = `<div class="chk bad">${esc(e.message)}</div>`; return; }
  if (j.status === 'queued' || j.status === 'running') {
    box.innerHTML = '<div class="chk">Reviewing the added lines…</div>';
    DEMO_T = setTimeout(() => demoShow(id), 2000);
    return;
  }
  if (j.status === 'error') { box.innerHTML = `<div class="chk bad">${esc(j.error)}</div>`; return; }
  const r = j.result, c = r.counts || {};
  const top = r.findings.slice(0, 5).map((f) => `<li><span class="qt-chip ${ciSev(f.severity)}">${esc(f.severity)}</span> <span class="mono">${esc(f.file)}:${f.line}</span> ${esc(f.title)}</li>`).join('');
  box.innerHTML = `<div class="demo-res">
    <b>${r.findings.length ? `${r.findings.length} problem(s) in the change: ${c.critical || 0} critical, ${c.major || 0} major, ${c.minor || 0} minor.` : 'Nothing risky found in the added lines.'}</b>
    ${r.modelError ? `<div class="chk warn">${esc(r.modelError)}</div>` : ''}
    ${top ? `<ul class="demo-f">${top}</ul>` : ''}
    <div class="demo-act"><button class="btn sm" type="button" id="demoOpenReview">Open the full review</button><button class="btn sm" type="button" id="demoToCicd">Do this on every push of my repository</button></div>
  </div>`;
  $d('demoOpenReview').onclick = async () => { showTab('cicd'); await ciLoad(); ciShowReview(id); };
  $d('demoToCicd').onclick = () => { showTab('cicd'); };
}
