// ==UserScript==
// @name         LinkedIn: save post
// @namespace    cc0-linkedin-copies
// @version      1.0.0
// @description  Adds a "Save" button to every LinkedIn post: expands the full text, captures author, headline, age, engagement and the post link, copies it to the clipboard as Markdown, and stores it in the local research database (bridge on 127.0.0.1:9341). Shift+click adds a note. Saves queue up while the bridge is offline.
// @match        https://www.linkedin.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_download
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @downloadURL  http://127.0.0.1:9340/linkedin-save-post.user.js
// @updateURL    http://127.0.0.1:9340/linkedin-save-post.user.js
// ==/UserScript==

(function () {
  'use strict';

  const ENDPOINT = GM_getValue('endpoint', 'http://127.0.0.1:9341/api/posts/save');
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const MENU_BTN = 'button[aria-label^="Open control menu for post"], button[aria-label^="Open control menu"]';
  const TEXT_SEL = '[data-testid="expandable-text-box"], .update-components-text, .feed-shared-inline-show-more-text, .feed-shared-update-v2__description';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------------ UI
  const css = document.createElement('style');
  css.textContent = `
    .tm-save-post{font:600 12px/1 system-ui,sans-serif;padding:5px 9px;margin:0 6px;border-radius:12px;border:1px solid #0a66c2;color:#0a66c2;background:transparent;cursor:pointer;align-self:center;white-space:nowrap}
    .tm-save-post:hover{background:#0a66c21a}
    .tm-save-post[data-state="busy"]{opacity:.6;cursor:progress}
    .tm-save-post[data-state="ok"]{border-color:#057642;color:#057642}
    .tm-save-post[data-state="queued"]{border-color:#b24020;color:#b24020}
    #tm-save-toast{position:fixed;right:18px;bottom:18px;z-index:99999;max-width:360px;padding:10px 14px;border-radius:8px;background:#1d2226;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px #0005;opacity:0;transition:opacity .2s;pointer-events:none}
    #tm-save-toast.show{opacity:1}`;
  document.head.appendChild(css);
  const toastEl = document.createElement('div');
  toastEl.id = 'tm-save-toast';
  document.body.appendChild(toastEl);
  let toastTimer;
  function toast(msg, ms = 3200) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  // ------------------------------------------------------------------ finding posts
  function cardFor(menuBtn) {
    let el = menuBtn.parentElement;
    for (let i = 0; el && i < 18; i++, el = el.parentElement) {
      if (el.querySelector(TEXT_SEL)) return el;
    }
    return null;
  }

  function inject() {
    for (const btn of document.querySelectorAll(MENU_BTN)) {
      if (btn.dataset.tmSave) continue;
      btn.dataset.tmSave = '1';
      const card = cardFor(btn);
      if (!card) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tm-save-post';
      b.textContent = 'Save';
      b.title = 'Save this post (copies Markdown + stores it). Shift+click to add a note.';
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        savePost(card, btn, b, e.shiftKey);
      });
      btn.parentElement.insertBefore(b, btn);
    }
  }

  // ------------------------------------------------------------------ reading a post
  async function expand(card) {
    const more =
      card.querySelector('[data-testid="expandable-text-button"]') ||
      card.querySelector('.feed-shared-inline-show-more-text__see-more-less-toggle') ||
      [...card.querySelectorAll('button')].find((x) => /^(…|\.\.\.)?\s*(see\s+)?more$/i.test((x.innerText || '').trim()));
    if (more && !/less/i.test(more.innerText || '')) {
      more.click();
      await sleep(400);
    }
  }

  function textOf(card) {
    const boxes = [...card.querySelectorAll(TEXT_SEL)].filter((b) => !b.parentElement.closest(TEXT_SEL)); // outermost only
    return boxes
      .map((b) => (b.innerText || '').replace(/(…|\.\.\.)\s*(see\s+)?more\s*$/i, '').trim())
      .filter(Boolean)
      .join('\n\n---\n\n');
  }

  function read(card) {
    const lines = card.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const img = card.querySelector('img[alt^="View "]');
    const a = card.querySelector('a[href*="/in/"], a[href*="/company/"]');
    const oldName = card.querySelector('.update-components-actor__title span[aria-hidden="true"]');
    const author =
      oldName?.innerText.trim() ||
      img?.alt.replace(/^View\s+/, '').replace(/^company:\s*/i, '').replace(/[’']s?\s+(profile|page)$/i, '').replace(/[’']s$/, '').trim() ||
      a?.innerText.trim().split('\n')[0].trim() ||
      null;
    const ageIdx = lines.findIndex((l) => /^\d+\s?(m|h|d|w|mo|yr)\b/.test(l));
    const nameIdx = lines.findIndex((l) => author && l.startsWith(author));
    const oldHead = card.querySelector('.update-components-actor__description span[aria-hidden="true"]');
    const head =
      oldHead?.innerText.trim() ||
      lines
        .slice(nameIdx + 1, ageIdx > 0 ? ageIdx : nameIdx + 6)
        .filter((l) => !/^•|^(1st|2nd|3rd\+?)$|^(Feed post|Book an appointment|Visit my website|View my newsletter|Follow|Connect)$/i.test(l))
        .sort((x, y) => y.length - x.length)[0] ||
      null;
    const all = card.innerText;
    const num = (re) => {
      const m = all.match(re);
      return m ? Number(m[1].replace(/,/g, '')) : null;
    };
    let reactions = num(/([\d,]+)\s+reactions?/i);
    if (reactions == null) {
      const m = all.match(/and\s+([\d,]+)\s+others?\s+reacted/i);
      if (m) reactions = Number(m[1].replace(/,/g, '')) + 1;
    }
    return {
      author,
      author_url: a ? a.href.split('?')[0] : null,
      headline: head,
      age: ageIdx >= 0 ? lines[ageIdx].match(/^\d+\s?(m|h|d|w|mo|yr)\b/)[0].replace(/\s/g, '') : null,
      text: textOf(card),
      reactions,
      comments: num(/([\d,]+)\s+comments?/i),
      reposts: num(/([\d,]+)\s+reposts?/i),
    };
  }

  // ------------------------------------------------------------------ the post link
  function linkFromDom(card) {
    if (/\/feed\/update\/|\/posts\//.test(location.pathname) && document.querySelectorAll(MENU_BTN).length <= 2) return location.href.split('?')[0];
    for (let el = card; el && el !== document.body; el = el.parentElement) {
      for (const at of el.attributes ?? []) {
        const m = at.value.match(/urn:li:(activity|ugcPost|share):\d{10,}/);
        if (m) return `https://www.linkedin.com/feed/update/${m[0]}/`;
      }
    }
    const a = card.querySelector('a[href*="/feed/update/urn:li:"], a[href*="/posts/"]');
    return a ? a.href.split('?')[0] : null;
  }

  /** Use LinkedIn's own "Copy link to post" with the clipboard write intercepted, then put things back. */
  async function linkFromMenu(menuBtn) {
    const clip = W.navigator.clipboard;
    const orig = clip && clip.writeText;
    let got = null;
    const onCopy = () => {
      const s = String(W.getSelection?.() ?? '');
      if (/^https?:\/\//.test(s)) got = s;
    };
    try {
      if (clip) {
        clip.writeText = function (t) {
          got = String(t);
          return Promise.resolve();
        };
      }
      document.addEventListener('copy', onCopy, true);
      menuBtn.click();
      let item = null;
      for (let i = 0; i < 20 && !item; i++) {
        await sleep(100);
        item = [...document.querySelectorAll('[role="menuitem"], [role="menu"] *, div[popover] *')].find((x) => /^copy link to post$/i.test((x.innerText || '').trim()));
      }
      if (!item) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return null;
      }
      item.click();
      for (let i = 0; i < 20 && !got; i++) await sleep(75);
      return got;
    } catch {
      return null;
    } finally {
      document.removeEventListener('copy', onCopy, true);
      if (clip) {
        try {
          if (orig) clip.writeText = orig;
          else delete clip.writeText;
        } catch {}
      }
    }
  }

  // ------------------------------------------------------------------ saving
  const metricsIn = (t) => [...new Set((t || '').match(/(\d[\d,]*(?:\.\d+)?\s?%|[$£€]\s?\d[\d,]*(?:\.\d+)?\s?[kmb]?\b|\b\d[\d,]*(?:\.\d+)?\s?x\b)/gi) || [])];

  function markdown(p) {
    const meta = [
      `**Author:** ${p.author ?? '?'}${p.author_url ? ` (${p.author_url})` : ''}`,
      p.headline && `**Headline:** ${p.headline}`,
      `**Posted:** ${p.age ?? '?'} before ${p.saved_at.slice(0, 16).replace('T', ' ')}`,
      `**Engagement:** ${p.reactions ?? 0} reactions · ${p.comments ?? 0} comments · ${p.reposts ?? 0} reposts`,
      p.link && `**Link:** ${p.link}`,
      p.note && `**Note:** ${p.note}`,
      metricsIn(p.text).length && `**Numbers:** ${metricsIn(p.text).join(' · ')}`,
    ].filter(Boolean);
    return `# ${p.author ?? 'LinkedIn post'}\n\n${meta.join('  \n')}\n\n---\n\n${p.text}\n`;
  }

  function send(p) {
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: ENDPOINT,
        headers: { 'content-type': 'application/json' },
        data: JSON.stringify(p),
        timeout: 8000,
        onload: (r) => {
          try {
            const j = JSON.parse(r.responseText);
            resolve(j.ok ? j : null);
          } catch {
            resolve(null);
          }
        },
        onerror: () => resolve(null),
        ontimeout: () => resolve(null),
      });
    });
  }

  function remember(p) {
    const arch = GM_getValue('archive', []);
    arch.unshift(p);
    GM_setValue('archive', arch.slice(0, 1000));
  }

  async function flushQueue(quiet) {
    const q = GM_getValue('queue', []);
    if (!q.length) return 0;
    const left = [];
    for (const p of q) if (!(await send(p))) left.push(p);
    GM_setValue('queue', left);
    const sent = q.length - left.length;
    if (sent && !quiet) toast(`Sent ${sent} queued post${sent === 1 ? '' : 's'} to the bridge.`);
    return sent;
  }

  async function savePost(card, menuBtn, button, withNote) {
    if (button.dataset.state === 'busy') return;
    const note = withNote ? prompt('Note for this post (e.g. which CV line it supports):', '') : null;
    if (withNote && note === null) return;
    button.dataset.state = 'busy';
    button.textContent = 'Saving…';
    try {
      await expand(card);
      const p = read(card);
      if (!p.text) throw new Error('could not find the post text');
      p.link = linkFromDom(card) || (await linkFromMenu(menuBtn));
      p.note = note || null;
      p.page_url = location.href;
      p.saved_at = new Date().toISOString();
      GM_setClipboard(markdown(p), 'text');
      remember(p);
      const r = await send(p);
      if (r) {
        button.dataset.state = 'ok';
        button.textContent = 'Saved ✓';
        toast(`Saved${r.isNew ? '' : ' (already stored, updated)'} and copied: ${p.author ?? 'post'}${r.numbers ? ` · ${r.numbers} numbers` : ''}${p.link ? '' : ' · no link found'}`);
        flushQueue(true);
      } else {
        GM_setValue('queue', [...GM_getValue('queue', []), p]);
        button.dataset.state = 'queued';
        button.textContent = 'Queued';
        toast('Copied. The bridge is not reachable, so the post is queued and will be sent when it is back.', 4500);
      }
    } catch (e) {
      button.dataset.state = '';
      button.textContent = 'Save';
      toast('Could not save: ' + e.message, 4500);
    }
  }

  // ------------------------------------------------------------------ menu commands
  const stamp = () => new Date().toISOString().slice(0, 10);
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    GM_download({ url, name, onload: () => URL.revokeObjectURL(url), onerror: () => URL.revokeObjectURL(url) });
  }
  GM_registerMenuCommand('Export saved posts (JSON)', () => download(`linkedin-saved-posts-${stamp()}.json`, JSON.stringify(GM_getValue('archive', []), null, 2), 'application/json'));
  GM_registerMenuCommand('Export saved posts (Markdown)', () => download(`linkedin-saved-posts-${stamp()}.md`, GM_getValue('archive', []).map(markdown).join('\n\n'), 'text/markdown'));
  GM_registerMenuCommand('Send queued posts now', async () => {
    const n = await flushQueue(false);
    if (!n) toast(GM_getValue('queue', []).length ? 'Bridge still not reachable.' : 'Nothing queued.');
  });
  GM_registerMenuCommand('Set bridge address…', () => {
    const v = prompt('Endpoint for saved posts:', ENDPOINT);
    if (v) GM_setValue('endpoint', v.trim());
  });

  // ------------------------------------------------------------------ start
  inject();
  new MutationObserver(() => inject()).observe(document.body, { childList: true, subtree: true });
  setTimeout(() => flushQueue(false), 4000);
  setInterval(() => flushQueue(true), 5 * 60000);
})();
