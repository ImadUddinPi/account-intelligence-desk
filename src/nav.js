// Shared top bar for every page (served at /nav.js): page links, a live busy/held pill, and a light/dark toggle.
(() => {
  // the six pages of the campaign system once they have taken over (data/desk.json), and always when one of them is open
  const desk = document.documentElement.dataset.desk || window.__deskOn;
  const fresh = [['/desk/today', 'Today'], ['/desk/chats', 'Chats'], ['/desk/campaigns', 'Campaigns'], ['/desk/deals', 'Deals'], ['/desk/companies', 'Companies'], ['/desk/signals', 'Signals'], ['/desk/system', 'System']];
  const pages = desk ? fresh : [['/', 'Operations'], ['/accounts', 'Accounts'], ['/campaign', 'Campaign'], ['/outreach', 'Outreach'], ['/people', 'People'], ['/companies', 'Companies'], ['/posts', 'Posts'], ['/jobs', 'Jobs']];
  if (window.__deskOn && location.pathname === '/') location.replace(`/desk/today${location.search}`);
  const here = location.pathname.replace(/\/$/, '') || '/';
  try {
    const t = localStorage.getItem('theme');
    if (t) document.documentElement.dataset.theme = t;
  } catch {}
  const css = `
  .ccnav { position:sticky; top:0; z-index:50; display:flex; align-items:center; gap:4px; padding:6px 12px; flex-wrap:wrap;
    background:var(--panel, var(--card, #fff)); border-bottom:1px solid var(--line, #e1e5eb); font:13px/1.4 "Segoe UI", system-ui, sans-serif; }
  .ccnav a { color:var(--mute, #637083); text-decoration:none; padding:4px 10px; border-radius:7px; }
  .ccnav a:hover { color:var(--ink, #18202c); background:var(--bg, #f4f5f7); }
  .ccnav a.on { color:var(--ink, #18202c); background:var(--bg, #f4f5f7); font-weight:600; }
  .ccnav .sp { flex:1; }
  .ccnav .pill { display:inline-flex; align-items:center; gap:6px; padding:2px 10px; border-radius:999px; border:1px solid var(--line, #e1e5eb); color:var(--mute, #637083); font-size:12px; text-decoration:none; }
  .ccnav .dot { width:7px; height:7px; border-radius:50%; background:currentColor; }
  .ccnav .ok { color:#12805c; } .ccnav .busy { color:#0a66c2; } .ccnav .held { color:#b26a00; } .ccnav .bad { color:#c0362c; }
  .ccnav button { font:inherit; font-size:12px; padding:2px 9px; border-radius:7px; border:1px solid var(--line, #e1e5eb); background:transparent; color:var(--mute, #637083); cursor:pointer; }
  .ccnav .ccbadge { display:inline-block; min-width:18px; padding:0 5px; border-radius:999px; background:#0a66c2; color:#fff; font-size:11px; font-weight:600; text-align:center; line-height:17px; }
  @media (max-width: 560px) { .ccnav { gap:2px; padding:6px 8px; } .ccnav a { padding:4px 6px; } }`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.append(st);
  const bar = document.createElement('nav');
  bar.className = 'ccnav';
  bar.innerHTML = pages.map(([u, l]) => `<a href="${u}" class="${u === here ? 'on' : ''}">${l}</a>`).join('') +
    `<span class="sp"></span>${window.__deskOn ? '' : desk ? '<a href="/" title="The pages from before">Old pages</a>' : '<a href="/desk/today" title="The new pages, with your real data"><b>New pages</b></a>'}<a class="pill" id="ccState" href="/" title="Browser and background work"><span class="dot"></span><span>…</span></a><button id="ccTheme" title="Light / dark">◐</button>`;
  document.body.prepend(bar);
  // with several logins: which one to look as. The choice lives in the address (?login=) and goes along to the next page
  const chosen = new URLSearchParams(location.search).get('login') ?? '';
  const withLogin = (u) => {
    const x = new URL(u, location.href);
    if (chosen && !x.searchParams.has('login')) x.searchParams.set('login', chosen);
    return x.pathname + x.search + x.hash;
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (chosen && a && a.origin === location.origin && !a.getAttribute('href').startsWith('#')) a.href = withLogin(a.href);
  }, true);
  fetch('/api/ops/logins').then((r) => r.json()).then(({ logins }) => {
    if (logins.length < 2 && !chosen) return;
    const s = document.createElement('select');
    s.title = 'Which LinkedIn login to look as';
    s.setAttribute('aria-label', s.title);
    s.style.cssText = 'font:inherit;font-size:12px;padding:2px 6px;border-radius:7px;border:1px solid var(--line, #e1e5eb);background:transparent;color:inherit';
    for (const l of [{ id: '', label: 'All logins' }, ...logins]) s.append(new Option(l.label, l.id, false, l.id === chosen));
    s.onchange = () => {
      const x = new URL(location.href);
      if (s.value) x.searchParams.set('login', s.value);
      else x.searchParams.delete('login');
      location.href = x.href;
    };
    bar.querySelector('#ccState').before(s);
  }).catch(() => {});
  // the old per-page "back to dashboard" links are covered by the bar
  for (const a of document.querySelectorAll('a.back')) a.remove();
  bar.querySelector('#ccTheme').onclick = () => {
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    const t = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem('theme', t);
    } catch {}
  };
  const pill = bar.querySelector('#ccState');
  async function poll() {
    try {
      const s = await (await fetch(withLogin('/status'), { cache: 'no-store' })).json();
      let held = false;
      try {
        held = !!(await (await fetch(withLogin('/api/ops/hold-state'), { cache: 'no-store' })).json()).held;
      } catch {}
      const [cls, txt] = !s.connected ? ['bad', 'browser not connected'] : held ? ['held', s.busy ? 'holding — finishing a step' : 'on hold'] : s.busy ? ['busy', 'working'] : ['ok', 'idle'];
      pill.className = 'pill ' + cls;
      pill.lastElementChild.textContent = txt;
    } catch {
      pill.className = 'pill bad';
      pill.lastElementChild.textContent = 'bridge down';
    }
  }
  // messages waiting on the outreach desk, as a small badge on its link
  async function badge() {
    try {
      const n = desk ? (await (await fetch(withLogin('/api/desk/count'), { cache: 'no-store' })).json()).total : (await (await fetch(withLogin('/api/outreach/count'), { cache: 'no-store' })).json()).toMessage;
      const a = bar.querySelector(desk ? 'a[href="/desk/today"]' : 'a[href="/outreach"]');
      a.querySelector('.ccbadge')?.remove();
      if (n) a.insertAdjacentHTML('beforeend', ` <span class="ccbadge">${n}</span>`);
    } catch {}
  }
  poll();
  badge();
  // a hidden tab does not poll; it catches up the moment it is shown again
  setInterval(() => !document.hidden && poll(), 8000);
  setInterval(() => !document.hidden && badge(), 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); badge(); } });
})();
