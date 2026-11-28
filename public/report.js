/**
 * The report path.
 *
 * There is no report endpoint and no report storage: the page fills in an
 * email draft and hands it to the reader's mail client. That is deliberate —
 * a report should reach the operator without the site becoming another place
 * that holds someone's complaint and their address.
 */

export const CONTACT = 'zaidthaersaadeh@gmail.com';

/** Accept what a person pastes: a full link, a bare domain, or a path. */
export function normalizePageUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // A pasted link may already carry a scheme. Anything that is not http(s) is
  // refused rather than silently prefixed into a nonsense URL.
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw)
    ? raw
    : `https://${raw.replace(/^\/+/, '')}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.toString();
  } catch {
    return '';
  }
}

/** The mailto a report button opens, subject first so the inbox can filter. */
export function reportMailto({ url = '', reason = '', details = '' } = {}, address = CONTACT) {
  const page = normalizePageUrl(url);
  const subject = page ? `Kiln report: ${page}` : 'Kiln report';
  const body = [
    'What is wrong:',
    reason ? `- ${reason}` : '- ',
    '',
    'Page or content:',
    page || '- (paste the link)',
    '',
    'Details:',
    String(details || '').trim() || '- ',
    '',
    'Sent from the Kiln report page.',
  ].join('\n');
  return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Wire the form: prefill from the query, then open the draft on submit. */
export function initReportForm(doc = globalThis.document) {
  const form = doc?.querySelector?.('[data-report-form]');
  if (!form) return;
  const urlField = form.querySelector('[name="url"]');
  const reasonField = form.querySelector('[name="reason"]');
  const detailsField = form.querySelector('[name="details"]');
  const status = doc.querySelector('[data-report-status]');

  const params = new URLSearchParams(globalThis.location?.search || '');
  if (urlField && params.get('url')) urlField.value = params.get('url');
  if (urlField && params.get('page')) urlField.value = params.get('page');
  if (reasonField && params.get('reason')) reasonField.value = params.get('reason');

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const href = reportMailto({
      url: urlField?.value,
      reason: reasonField?.value,
      details: detailsField?.value,
    });
    if (status) {
      status.textContent = urlField?.value && !normalizePageUrl(urlField.value)
        ? 'That link is not an http(s) address. Paste the page link, or continue without it.'
        : 'Opening your email app with the report filled in.';
    }
    globalThis.location.href = href;
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initReportForm());
  } else {
    initReportForm();
  }
}
