/* ---------- login fields shared by UI Tests, Full test, Checks on push and the runs of generated tests ----------
   One user is a user name and a password. A scenario with several (lib/ui-users.js) gives each a name; a row without a
   login is a visitor. Passwords stay in the page only until the request is sent. */
const LOGINS_MAX=4;
const loginInputs=(id,label,saved)=>`<input type="text"${id?` id="${id}User"`:''} class="u-user-login" aria-label="User name${label?' of '+esc(label):''}" placeholder="User name" autocomplete="off" spellcheck="false"><input type="password"${id?` id="${id}Pass"`:''} class="u-user-pass" aria-label="Password${label?' of '+esc(label):''}" placeholder="${saved?'saved, type to replace':'Password'}" autocomplete="new-password">`;
/**
 * The form where users are added. p: the prefix of the ids; it fills #<p>Logins with #<p>User, #<p>Pass and the rows of
 * the other users. Returns { body, clear, set }.
 */
function loginForm(p){
  const box=$('#'+p+'Logins');
  box.classList.add('u-logins');
  box.innerHTML=`<div class="u-cred" data-first><input type="text" class="u-user-name" aria-label="Name in the scenario" placeholder="Name in the scenario, e.g. employee" autocomplete="off" maxlength="30" hidden>${loginInputs(p)}</div><div data-more></div>
    <button type="button" class="btn sm u-user-add">Add another user</button>
    <p class="u-user-note" hidden>Call each user in the scenario by the name given here. Leave the login empty for a visitor who is not signed in.</p>`;
  const first=box.querySelector('[data-first]'),more=box.querySelector('[data-more]'),add=box.querySelector('.u-user-add'),note=box.querySelector('.u-user-note');
  const f=(row,c)=>row.querySelector('.'+c);
  const rows=()=>[...more.children];
  const show=()=>{
    const n=rows().length;
    f(first,'u-user-name').hidden=!n;first.classList.toggle('u-cred3',!!n);
    note.hidden=!n;add.hidden=n>=LOGINS_MAX-1;
  };
  const addRow=(u={})=>{
    const d=document.createElement('div');d.className='u-cred u-cred3 u-user';
    d.innerHTML=`<input type="text" class="u-user-name" aria-label="Name in the scenario" placeholder="${rows().length?'Name in the scenario':'Name, e.g. manager'}" autocomplete="off" maxlength="30">${loginInputs('','',u.passwordSet)}<button type="button" class="icon-btn" aria-label="Remove this user" title="Remove this user">${ico('x',13)}</button>`;
    f(d,'u-user-name').value=u.label||'';f(d,'u-user-login').value=u.username||'';
    d.querySelector('button').onclick=()=>{d.remove();show();add.focus()};
    more.appendChild(d);show();
    return d;
  };
  add.onclick=()=>{const d=addRow(),name=f(first,'u-user-name');(name.value?f(d,'u-user-name'):name).focus()};
  return {
    body(){
      const more=rows().map(d=>({label:f(d,'u-user-name').value,username:f(d,'u-user-login').value,password:f(d,'u-user-pass').value}));
      return {username:f(first,'u-user-login').value,password:f(first,'u-user-pass').value,...(more.length?{userLabel:f(first,'u-user-name').value,users:more}:{})};
    },
    clear(){box.querySelectorAll('.u-user-pass').forEach(i=>{i.value=''})},
    /** The values of a saved rule: passwords are only said to be there. */
    set(v={}){
      more.innerHTML='';
      f(first,'u-user-name').value=v.userLabel||'';f(first,'u-user-login').value=v.username||'';f(first,'u-user-pass').value='';
      f(first,'u-user-pass').placeholder=v.passwordSet?'saved, type to replace':'Password';
      (v.users||[]).forEach(addRow);show();
    },
  };
}
/** Fields for the logins of a run whose users are known: one row, or one per name. id: the prefix of the first row's ids. */
function loginRows(id,names){
  return names&&names.length>1
    ?`<div class="tr-users" data-logins>${names.map((u,i)=>`<div class="u-cred" data-login-of="${esc(u)}"><span class="tr-who">${esc(u)}</span>${loginInputs(i?'':id,u)}</div>`).join('')}</div>`
    :`<div class="u-cred" data-logins>${loginInputs(id)}</div>`;
}
/** What was typed in loginRows, as the fields of a request. {} when the rows are not on the page. */
function loginTyped(root){
  const box=root&&root.querySelector('[data-logins]');
  if(!box)return {};
  const val=d=>({username:d.querySelector('.u-user-login').value,password:d.querySelector('.u-user-pass').value});
  const [first,...others]=[...box.querySelectorAll('[data-login-of]')].map(d=>({label:d.dataset.loginOf,...val(d)}));
  return first?{username:first.username,password:first.password,userLabel:first.label,users:others}:val(box);
}
