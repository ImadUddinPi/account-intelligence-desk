// One-off: create a Companies House REST API key in the tab the user already has open (their Edge, signed in).
//   args: { step: 'inspect' }  read the page and list the form fields (changes nothing)
//         { step: 'create', fields: {name: value}, submit: true }  fill the fields and press the create button, then
//         read the new key from the page and save it to data/secrets.json as companies_house (the key is never logged)
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

export default async ({ page, h, log, args = {} }) => {
  const pages = page.context().pages();
  const ch = pages.filter((p) => /developer\.company-information\.service\.gov\.uk/.test(p.url()));
  const tab = ch.find((p) => /api-key\/add/.test(p.url())) ?? ch.find((p) => /manage-applications/.test(p.url())) ?? ch[0];
  log(`companies house tabs: ${ch.map((p) => p.url().replace(/\?.*/, '').slice(-60)).join(' | ')}`);
  if (!tab) return { summary: 'no Companies House tab found among: ' + pages.map((p) => p.url().replace(/\?.*/, '').slice(0, 60)).join(' | ') };
  const url = tab.url().replace(/\?.*/, '');
  if (args.step === 'inspect') {
    const info = await tab.evaluate(() => {
      const main = document.querySelector('main') ?? document.body;
      const fields = [...main.querySelectorAll('input, select, textarea')].map((e) => ({
        tag: e.tagName.toLowerCase(), type: e.type, name: e.name, id: e.id, value: e.type === 'password' ? '' : (e.value ?? '').slice(0, 60), checked: e.checked,
        label: (document.querySelector(`label[for="${e.id}"]`)?.innerText ?? e.closest('label')?.innerText ?? '').trim().slice(0, 100),
        options: e.tagName === 'SELECT' ? [...e.options].map((o) => o.text).slice(0, 12) : undefined,
      }));
      const buttons = [...main.querySelectorAll('button, input[type=submit], a.govuk-button')].map((b) => (b.innerText || b.value || '').trim().slice(0, 50));
      return { text: main.innerText.replace(/\s+/g, ' ').slice(0, 1500), fields, buttons };
    });
    return { summary: JSON.stringify({ url, ...info }).slice(0, 3500) };
  }
  if (args.step === 'create') {
    for (const [name, value] of Object.entries(args.fields ?? {})) {
      const el = tab.locator(`[name="${name}"], #${name}`).first();
      if (!(await el.count())) { log(`field not found: ${name}`); continue; }
      const type = await el.evaluate((e) => e.type);
      await h.sleep(500 + Math.random() * 900);
      if (type === 'radio' || type === 'checkbox') await el.check();
      else if (await el.evaluate((e) => e.tagName === 'SELECT')) await el.selectOption({ label: String(value) }).catch(() => el.selectOption(String(value)));
      else await el.fill(String(value));
    }
    if (!args.submit) return { url, summary: 'filled, not submitted' };
    await h.sleep(1200);
    await tab.locator('main button[type="submit"], main input[type="submit"], main button:has-text("Create"), main a.govuk-button:has-text("Create")').first().click();
    await tab.waitForLoadState('domcontentloaded');
    await h.sleep(2500);
    const after = await tab.evaluate(() => (document.querySelector('main') ?? document.body).innerText.replace(/\s+/g, ' ').slice(0, 900));
    // the key is shown on the result page or on the application page: find a 32+ character token
    let token = (after.match(/\b[A-Za-z0-9_-]{32,64}\b/) ?? [])[0] ?? null;
    if (!token) {
      const t2 = await tab.evaluate(() => [...document.querySelectorAll('main code, main .govuk-summary-list__value, main input[readonly], main dd')].map((e) => (e.value ?? e.innerText ?? '').trim()).filter((x) => /^[A-Za-z0-9_-]{32,64}$/.test(x)));
      token = t2[0] ?? null;
    }
    if (token) {
      const f = path.join(root, 'data', 'secrets.json');
      const s = JSON.parse(readFileSync(f, 'utf8'));
      s.companies_house = token;
      writeFileSync(f, JSON.stringify(s, null, 2));
      return { url: tab.url().replace(/\?.*/, ''), summary: `key created and saved (${token.length} characters)`, page: after.replace(token, '[key]') };
    }
    return { url: tab.url().replace(/\?.*/, ''), summary: 'submitted; no key found on the page', page: after };
  }
  return { summary: 'unknown step' };
};
