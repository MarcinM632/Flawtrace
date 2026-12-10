// Single sign-on: the e-mail says which company's provider to use. The address keeps the page to go to afterwards.
(function () {
  const p = gw.params;
  if (p.get('sso_error')) gw.show(gw.$('#notice'), 'err', p.get('sso_error'));
  gw.$('#ssoBtn').addEventListener('click', () => {
    const email = gw.$('#email').value.trim();
    if (!email) { gw.show(gw.$('#err'), 'err', 'Enter your work e-mail first, then press Sign in with SSO.'); gw.$('#email').focus(); return; }
    location.href = '/_gw/sso/start?email=' + encodeURIComponent(email) + '&next=' + encodeURIComponent(gw.safeNext(p.get('next')));
  });
})();
