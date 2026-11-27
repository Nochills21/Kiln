import type { Page } from 'playwright';
import type { UIDefect, UIInteractionResult } from './uiTypes.js';

/**
 * Stage C: bounded interaction smoke testing.
 *
 * The prober discovers accessible controls, excludes destructive actions, and
 * checks that a click actually changes observable UI state. A click that throws
 * or does nothing is a defect; it is not treated as "rendered successfully".
 */

interface ProbeCandidate {
  index: number;
  label: string;
  role: string;
  selector: string;
  kind: 'button' | 'link' | 'textbox' | 'other';
  href: string;
}

export interface ProbeIssues {
  exceptions: number;
  consoleErrors: number;
  network: number;
}

interface ProbeOptions {
  page: Page;
  route: string;
  viewport: string;
  limit: number;
  issues: ProbeIssues;
  onNetworkFailure?: (failure: { url: string; status: number }) => void;
}

interface PageState {
  url: string;
  hash: number;
  count: number;
  dialogs: number;
  aria: string;
  active: string;
  values: string;
}

function stateInPage(): PageState {
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60_000);
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const aria = Array.from(
    document.querySelectorAll('[aria-expanded], [aria-selected], [aria-checked], [role="dialog"]'),
  )
    .slice(0, 40)
    .map((element) => {
      const attrs = ['aria-expanded', 'aria-selected', 'aria-checked', 'role']
        .map((name) => element.getAttribute(name))
        .filter(Boolean)
        .join(':');
      return `${element.tagName}${attrs}`;
    })
    .join('|');
  const values = Array.from(document.querySelectorAll('input, textarea, select'))
    .slice(0, 20)
    .map((element) => {
      if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
        return `${element.name || element.id}:${element.checked}`;
      }
      return `${element.getAttribute('name') || element.id}:${(element as HTMLInputElement).value || ''}`;
    })
    .join('|');
  return {
    url: location.href,
    hash,
    count: document.querySelectorAll('body *').length,
    dialogs: document.querySelectorAll('[role="dialog"], dialog[open]').length,
    aria,
    active:
      document.activeElement?.tagName +
      ':' +
      (document.activeElement?.getAttribute('id') ||
        document.activeElement?.getAttribute('aria-label') ||
        ''),
    values,
  };
}

function stateSignature(state: PageState): string {
  // Focus alone is not an observable response: every button receives focus
  // when clicked. A dead button must change content, URL, ARIA state, a dialog
  // or a value.
  return `${state.url}|${state.hash}|${state.count}|${state.dialogs}|${state.aria}|${state.values}`;
}

async function discover(page: Page, limit: number): Promise<ProbeCandidate[]> {
  return page.evaluate((max) => {
    const clean = (value: string, size = 90): string =>
      value.replace(/\s+/g, ' ').replace(/["\n\r\t]/g, "'").trim().slice(0, size);
    const cssPath = (element: Element): string => {
      if (element.id) return `#${CSS.escape(element.id)}`;
      const parts: string[] = [];
      let node: Element | null = element;
      while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 5) {
        const tag = node.tagName.toLowerCase();
        if (tag === 'body' || tag === 'html') {
          parts.unshift(tag);
          break;
        }
        const parent: Element | null = node.parentElement;
        if (!parent) {
          parts.unshift(tag);
          break;
        }
        const siblings = Array.from(parent.children).filter(
          (entry: Element) => entry.tagName === node!.tagName,
        );
        parts.unshift(
          siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag,
        );
        node = parent;
      }
      return parts.join(' > ');
    };
    const destructive =
      /delete|remove|log\s*out|sign\s*out|reset|pay|purchase|checkout|buy|subscribe|unsubscribe|destroy|cancel\s+account|drop\s+table/i;
    const visible = (element: Element): boolean => {
      const style = getComputedStyle(element);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        (element as HTMLButtonElement).disabled
      ) {
        return false;
      }
      const rect = element.getBoundingClientRect();
      return (
        rect.width >= 8 &&
        rect.height >= 8 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth
      );
    };
    const nameFor = (element: Element): string => {
      const aria = element.getAttribute('aria-label');
      if (aria) return clean(aria);
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' ');
        if (text.trim()) return clean(text);
      }
      if (element instanceof HTMLInputElement) {
        if (element.placeholder) return clean(element.placeholder);
        if (element.value && element.type !== 'password') return clean(element.value);
      }
      return clean(element.textContent || '') || clean(element.getAttribute('title') || '');
    };

    for (const old of document.querySelectorAll('[data-kiln-probe]')) {
      old.removeAttribute('data-kiln-probe');
    }

    const elements = Array.from(
      document.querySelectorAll(
        'button, a[href], [role="button"], [role="tab"], [role="menuitem"], input:not([type="hidden"]), textarea, select',
      ),
    );
    const candidates: ProbeCandidate[] = [];
    let index = 0;
    for (const element of elements) {
      if (candidates.length >= max) break;
      if (!visible(element)) continue;
      const tag = element.tagName;
      const type = element instanceof HTMLInputElement ? element.type : '';
      if (tag === 'INPUT' && ['checkbox', 'radio', 'file', 'color', 'range', 'date', 'time'].includes(type)) {
        continue;
      }
      if (element instanceof HTMLButtonElement && element.type === 'submit' && element.form) continue;
      const label = nameFor(element);
      if (destructive.test(label)) continue;
      const href = element instanceof HTMLAnchorElement ? element.getAttribute('href') || '' : '';
      if (href === '#' || /^javascript:/i.test(href)) continue;
      if (element instanceof HTMLAnchorElement && href && !href.startsWith('/') && !href.startsWith('#')) {
        continue;
      }
      const role =
        element.getAttribute('role') ||
        (tag === 'A'
          ? 'link'
          : tag === 'BUTTON'
            ? 'button'
            : tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && type !== 'submit')
              ? 'textbox'
              : 'control');
      const kind: ProbeCandidate['kind'] =
        tag === 'A' ? 'link' : tag === 'BUTTON' ? 'button' : role === 'textbox' ? 'textbox' : 'other';
      const marker = `probe-${index}`;
      element.setAttribute('data-kiln-probe', marker);
      candidates.push({
        index,
        label: label || role,
        role,
        selector: cssPath(element),
        kind,
        href,
      });
      index += 1;
    }
    return candidates;
  }, limit);
}

export async function probeInteractions({
  page,
  route,
  viewport,
  limit,
  issues,
  onNetworkFailure,
}: ProbeOptions): Promise<{ results: UIInteractionResult[]; defects: UIDefect[] }> {
  const results: UIInteractionResult[] = [];
  const defects: UIDefect[] = [];
  if (limit <= 0) return { results, defects };

  const candidates = await discover(page, Math.min(limit, 8));
  page.on('response', (response) => {
    if (response.status() >= 500) {
      onNetworkFailure?.({ url: response.url(), status: response.status() });
    }
  });

  for (const candidate of candidates) {
    const before = await page.evaluate(stateInPage);
    const beforeSignature = stateSignature(before);
    const errorBefore = { ...issues };
    const marker = `[data-kiln-probe="probe-${candidate.index}"]`;
    let actionError = '';
    try {
      if (candidate.kind === 'textbox' && /search|filter|query/i.test(candidate.label)) {
        await page.locator(marker).fill('kiln', { timeout: 1_500 });
      } else {
        await page.locator(marker).click({ timeout: 1_500, noWaitAfter: true });
      }
    } catch (error) {
      actionError = error instanceof Error ? error.message : String(error);
    }

    if (!actionError) {
      try {
        await page.waitForFunction(
          (previous) => {
            const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60_000);
            let hash = 2166136261;
            for (let index = 0; index < text.length; index += 1) {
              hash ^= text.charCodeAt(index);
              hash = Math.imul(hash, 16777619);
            }
            const aria = Array.from(
              document.querySelectorAll(
                '[aria-expanded], [aria-selected], [aria-checked], [role="dialog"]',
              ),
            )
              .slice(0, 40)
              .map((element) => {
                const attrs = ['aria-expanded', 'aria-selected', 'aria-checked', 'role']
                  .map((name) => element.getAttribute(name))
                  .filter(Boolean)
                  .join(':');
                return `${element.tagName}${attrs}`;
              })
              .join('|');
            const values = Array.from(document.querySelectorAll('input, textarea, select'))
              .slice(0, 20)
              .map((element) => {
                if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
                  return `${element.name || element.id}:${element.checked}`;
                }
                return `${element.getAttribute('name') || element.id}:${(element as HTMLInputElement).value || ''}`;
              })
              .join('|');
            const next = `${location.href}|${hash}|${document.querySelectorAll('body *').length}|${
              document.querySelectorAll('[role="dialog"], dialog[open]').length
            }|${aria}|${values}`;
            return next !== previous;
          },
          beforeSignature,
          { timeout: 900, polling: 80 },
        );
      } catch {
        // A timeout here is the observation window for a no-op control.
      }
    }

    let after = before;
    try {
      after = await page.evaluate(stateInPage);
    } catch {
      // A navigation can destroy the old context; wait for the new document.
      try {
        await page.waitForLoadState('domcontentloaded', { timeout: 2_000 });
        after = await page.evaluate(stateInPage);
      } catch {
        after = { ...before, url: page.url() };
      }
    }

    // A search/filter field must change the result surface, not merely echo the
    // typed text into its own value. Other controls use the full state.
    const comparable = /search|filter|query/i.test(candidate.label)
      ? { ...after, values: before.values }
      : after;
    const changed = stateSignature(comparable) !== beforeSignature;
    const newExceptions = issues.exceptions - errorBefore.exceptions;
    const newConsole = issues.consoleErrors - errorBefore.consoleErrors;
    const newNetwork = issues.network - errorBefore.network;
    const crashed = newExceptions > 0 || newConsole > 0 || newNetwork > 0 || Boolean(actionError);

    let outcome: UIInteractionResult['outcome'] = 'responded';
    let detail = changed
      ? `${after.url !== before.url ? 'navigated' : 'observable UI state changed'}`
      : 'no observable change';
    if (crashed) {
      outcome = 'error';
      detail = actionError || `interaction produced ${newExceptions} exception(s), ${newConsole} console error(s), ${newNetwork} network failure(s)`;
    } else if (!changed) {
      outcome = 'dead';
    } else if (candidate.kind === 'link' && after.url !== before.url && /\/404(?:[/?#]|$)/.test(after.url)) {
      outcome = 'error';
      detail = 'navigation landed on a 404 route';
    }

    results.push({
      route,
      viewport,
      label: candidate.label,
      role: candidate.role,
      selector: candidate.selector,
      outcome,
      detail,
    });

    if (outcome === 'dead') {
      defects.push({
        id: '',
        source: 'interaction',
        severity: 'MAJOR',
        category: 'dead-control',
        viewport,
        route,
        selector: candidate.selector,
        aria_context: `${candidate.role} "${candidate.label}"`,
        evidence: `clicking the control changed no URL, DOM text, ARIA state, dialog, input value, or active element`,
        expected: 'every visible control produces a real navigation, state, dialog, or content change',
        suggested_fix:
          'Wire the handler or link target. If the control is intentionally disabled, render it disabled with an explanatory state instead of a clickable no-op.',
        artifact_id: '',
      });
    } else if (outcome === 'error') {
      defects.push({
        id: '',
        source: 'interaction',
        severity: 'BLOCKER',
        category: 'runtime-crash',
        viewport,
        route,
        selector: candidate.selector,
        aria_context: `${candidate.role} "${candidate.label}"`,
        evidence: detail.slice(0, 500),
        expected: 'interacting with a primary control does not throw or fail a request',
        suggested_fix:
          'Fix the handler or network call that fails on interaction; catch expected errors and render an inline error state.',
        artifact_id: '',
      });
    }
  }

  return { results, defects };
}
