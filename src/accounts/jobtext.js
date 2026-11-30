// E4: what a job advert's full text tells us. Pure extraction from the advert text (nothing is guessed): tools named,
// the verbs that show change versus upkeep, urgency wording, who the role reports to, and the sentence that states the
// goal. Every field is a phrase found in the text, with the sentence kept as evidence.
const TOOLS = ['HubSpot', 'Salesforce', 'Pipedrive', 'Zoho', 'Clay', 'Apollo', 'ZoomInfo', 'Lusha', 'Outreach', 'Salesloft', 'Instantly', 'Lemlist', 'HeyReach', 'LinkedIn Sales Navigator', 'Sales Navigator', 'Mailchimp', 'Klaviyo', 'ActiveCampaign', 'Cvent', 'Swapcard', 'Whova', 'Eventbrite', 'Monday.com', 'Asana', 'Notion', 'Excel', 'Power BI', 'Tableau', 'Google Analytics', 'Canva'];
const CHANGE = ['build', 'establish', 'launch', 'grow', 'scale', 'expand', 'develop new', 'set up', 'stand up', 'create a pipeline', 'new business', 'generate leads', 'prospect', 'cold call', 'outbound', 'win new'];
const URGENT = ['immediately', 'urgent', 'as soon as possible', 'asap', 'start date', 'first 90 days', 'first 30 days', 'fast-paced', 'rapidly growing', 'hit the ground running'];

const sentence = (text, i, len) => {
  let a = i;
  while (a > 0 && !/[.!?\n]/.test(text[a - 1]) && i - a < 160) a--;
  let b = i + len;
  while (b < text.length && !/[.!?\n]/.test(text[b]) && b - i < 200) b++;
  return text.slice(a, b + 1).replace(/\s+/g, ' ').trim();
};
export function extract(text) {
  const t = String(text ?? '').replace(/\r/g, '');
  const low = t.toLowerCase();
  const out = { tools: [], change: [], urgency: [], reports_to: null, target: null, length: t.length };
  for (const k of TOOLS) if (new RegExp(`(^|[^a-z])${k.toLowerCase().replace(/[.]/g, '\.')}([^a-z]|$)`).test(low)) out.tools.push(k);
  for (const k of CHANGE) {
    const i = low.indexOf(k);
    if (i >= 0) out.change.push({ phrase: k, evidence: sentence(t, i, k.length).slice(0, 220) });
  }
  for (const k of URGENT) {
    const i = low.indexOf(k);
    if (i >= 0) out.urgency.push({ phrase: k, evidence: sentence(t, i, k.length).slice(0, 220) });
  }
  const rep = t.match(/report(?:s|ing)?\s+(?:directly\s+)?to\s+(?:the\s+)?([A-Z][A-Za-z&' -]{3,60})/);
  if (rep) out.reports_to = rep[1].trim();
  const tgt = t.match(/(?:target|quota|goal)s?[^.\n]{0,40}(?:£|\$|€)\s?[\d,.]+[kKmM]?[^.\n]{0,60}/i);
  if (tgt) out.target = tgt[0].replace(/\s+/g, ' ').slice(0, 160);
  out.change = out.change.slice(0, 4);
  out.urgency = out.urgency.slice(0, 2);
  return out;
}
