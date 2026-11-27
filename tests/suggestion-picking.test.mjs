import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

import { bindSuggestionPicking } from '../public/suggestion-picking.js';

function setup() {
  const dom = new JSDOM(`
    <div id="transcript">
      <div class="suggestion" role="button" tabindex="0" data-suggest="the cheaper production option">
        <span class="suggestion-text">Tell me more about the cheaper production option</span>
        <a class="cite-link" href="#source">[1]</a>
      </div>
    </div>
  `);
  const document = dom.window.document;
  const transcript = document.querySelector('#transcript');
  const picks = [];
  bindSuggestionPicking(transcript, (suggestion) => picks.push(suggestion.dataset.suggest));
  return { dom, document, transcript, picks };
}

const click = (window, target) => {
  const event = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

test('clicking a citation inside a suggestion does not submit it', () => {
  const { dom, transcript, picks } = setup();
  const citation = transcript.querySelector('.cite-link');

  const event = click(dom.window, citation);

  assert.deepEqual(picks, [], 'the link click must not become a suggestion');
  assert.equal(event.defaultPrevented, false, 'the link must still open normally');
});

test('clicking the suggestion body still submits it', () => {
  const { dom, transcript, picks } = setup();
  const body = transcript.querySelector('.suggestion-text');

  click(dom.window, body);

  assert.deepEqual(picks, ['the cheaper production option']);
});

test('the client binds the picker to the transcript', () => {
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(
    app,
    /bindSuggestionPicking\(\$\('#transcript'\), pickSuggestion\)/,
    'app.js must use the tested picker for transcript suggestions',
  );
});
