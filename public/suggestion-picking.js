/**
 * Suggestion clicks are picks, except when the click landed on a link.
 *
 * A suggestion can contain a citation such as [1]. That citation is a real
 * link and must open normally; only a click on the suggestion itself should
 * send its prompt. Kept DOM-free apart from `closest` so a small jsdom test can
 * exercise the same binding the client uses.
 */
export function suggestionFromClick(target) {
  if (!target || typeof target.closest !== 'function') return null;
  if (target.closest('a[href]')) return null;
  return target.closest('[data-suggest]');
}

/**
 * Bind suggestion picking to a transcript-like root. Returns nothing; the
 * caller supplies the action so this module stays independent of chat state.
 */
export function bindSuggestionPicking(root, pick) {
  if (!root || typeof pick !== 'function') return;

  root.addEventListener('click', (event) => {
    const suggestion = suggestionFromClick(event.target);
    if (suggestion) pick(suggestion);
  });

  // The suggestion is a role=button element, so give it the keyboard path a
  // native button would have had. A focused citation keeps its own Enter
  // behaviour because the target is a link and no pick is returned.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const suggestion = suggestionFromClick(event.target);
    if (!suggestion) return;
    event.preventDefault();
    pick(suggestion);
  });
}
