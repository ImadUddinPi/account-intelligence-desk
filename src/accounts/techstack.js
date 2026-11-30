// E1: technology and email set-up of an account, from its public home page and DNS (no login, no LinkedIn).
// Facts written per account (research store, source 'tech'):
//   tech_stack   [names]            tools seen in the page source
//   event_app    "Swapcard" ...     the event / registration platform, when one is visible
//   runs_ads     ["Meta pixel", ...]  advertising pixels on the page (they pay for demand)
//   email_setup  { mx, spf, dmarc } mail provider and authentication (dmarc: none | p=none | p=quarantine | p=reject)
// Every value comes from what we fetched; nothing is inferred. A failed fetch writes no facts and is retried later.
import dns from 'node:dns/promises';

const STACK = {
  // event and registration platforms
  Eventbrite: /eventbrite\./i, Cvent: /cvent\.com/i, Swapcard: /swapcard/i, Whova: /whova/i, Brella: /brella\.io/i, 'Ti.to': /ti\.to\/|tito\.io/i, Bizzabo: /bizzabo/i, Hopin: /hopin\./i, 'Event Espresso': /event-espresso/i, Tickettailor: /tickettailor/i, Ticketsource: /ticketsource/i, Pretix: /pretix/i, Zuddl: /zuddl/i, Grip: /grip\.events/i, Lyyti: /lyyti/i,
  // marketing and sales
  HubSpot: /hs-scripts|hubspot/i, Salesforce: /salesforce\.com|pardot/i, Mailchimp: /mailchimp|list-manage\.com/i, Klaviyo: /klaviyo/i, Brevo: /brevo|sendinblue/i, ActiveCampaign: /activecampaign/i, Intercom: /intercom/i, Drift: /drift\.com/i, 'Zoho': /zoho/i,
  // analytics and advertising
  'Google Analytics': /googletagmanager\.com|google-analytics\.com|gtag\(/i, 'Meta pixel': /fbq\(|connect\.facebook\.net\/.*fbevents/i, 'LinkedIn Insight': /snap\.licdn\.com|px\.ads\.linkedin\.com/i, 'Google Ads': /googleadservices|doubleclick\.net|AW-\d{6,}/i, 'TikTok pixel': /analytics\.tiktok\.com/i, Hotjar: /hotjar/i, Clarity: /clarity\.ms/i,
  // site platform
  WordPress: /wp-content|wp-includes/i, Wix: /wixstatic|wix\.com/i, Squarespace: /squarespace/i, Webflow: /webflow/i, Shopify: /cdn\.shopify/i, Framer: /framer\./i,
};
const EVENT_APPS = ['Swapcard', 'Whova', 'Brella', 'Cvent', 'Bizzabo', 'Hopin', 'Zuddl', 'Grip', 'Lyyti'];
const TICKETING = ['Eventbrite', 'Ti.to', 'Event Espresso', 'Tickettailor', 'Ticketsource', 'Pretix'];
const ADS = ['Meta pixel', 'LinkedIn Insight', 'Google Ads', 'TikTok pixel'];

const host = (url) => {
  try {
    return new URL(/^https?:/i.test(url) ? url : 'https://' + url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

export async function detect(website) {
  const dom = host(website);
  if (!dom) return null;
  const out = { domain: dom, at: new Date().toISOString() };
  try {
    const r = await fetch('https://' + dom, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; account-research)' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (r.ok) {
      const html = (await r.text()).slice(0, 800000);
      out.stack = Object.entries(STACK).filter(([, re]) => re.test(html)).map(([k]) => k);
    }
  } catch {}
  try {
    const mx = (await dns.resolveMx(dom).catch(() => [])).map((m) => m.exchange.toLowerCase());
    const txt = (await dns.resolveTxt(dom).catch(() => [])).map((t) => t.join(''));
    const dm = (await dns.resolveTxt('_dmarc.' + dom).catch(() => [])).map((t) => t.join(''));
    const dmarc = dm.find((t) => /^v=DMARC1/i.test(t));
    out.email = {
      mx: mx.some((m) => /google|aspmx/.test(m)) ? 'Google Workspace' : mx.some((m) => /outlook|protection\.outlook/.test(m)) ? 'Microsoft 365' : mx.some((m) => /mimecast/.test(m)) ? 'Mimecast' : mx[0] ?? null,
      spf: txt.some((t) => /^v=spf1/i.test(t)),
      dmarc: dmarc ? (dmarc.match(/p=(\w+)/i)?.[1] ? 'p=' + dmarc.match(/p=(\w+)/i)[1].toLowerCase() : 'present') : 'none',
    };
  } catch {}
  if (!out.stack && !out.email) return null;
  return out;
}

/** the facts to store for a detection result */
export function facts(d) {
  const f = {};
  if (d.stack) {
    f.tech_stack = d.stack;
    const app = d.stack.find((s) => EVENT_APPS.includes(s));
    if (app) f.event_app = app;
    const tick = d.stack.find((s) => TICKETING.includes(s));
    if (tick) f.ticketing = tick;
    const ads = d.stack.filter((s) => ADS.includes(s));
    f.runs_ads = ads; // empty list = no advertising pixel on the home page
  }
  if (d.email) f.email_setup = d.email;
  f.tech_checked_at = d.at;
  return f;
}
