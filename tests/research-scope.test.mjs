import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isEvidenceQuestion,
  researchAppliesTo,
  researchLabel,
  researchScope,
} from '../public/research-scope.js';
import { isLiteratureQuery } from '../worker/research.js';

test('the scope names what the deployment can search', () => {
  assert.equal(researchScope({ research: true, researchWeb: true, researchPapers: true }), 'web');
  assert.equal(researchScope({ research: true, researchWeb: true, researchPapers: false }), 'web');
  assert.equal(researchScope({ research: true, researchWeb: false, researchPapers: true }), 'papers');
  // Older status payloads only carry `research`; the conservative reading is
  // "papers", which at worst keeps a general question local.
  assert.equal(researchScope({ research: true }), 'papers');
  assert.equal(researchScope({ research: false }), 'off');
  assert.equal(researchScope(undefined), 'unknown');
});

test('a general question stays local on a literature-only deployment', () => {
  const papers = { research: true, researchWeb: false, researchPapers: true };
  assert.equal(researchAppliesTo('how does a heat pump move heat', papers), false);
  assert.equal(researchAppliesTo('what is the capital of Iceland', papers), false);
  assert.equal(researchAppliesTo('Is there evidence that lazy loading improves LCP?', papers), true);
  assert.equal(researchAppliesTo('any papers on heat pump efficiency', papers), true);
});

test('a web deployment sends general questions to research', () => {
  const web = { research: true, researchWeb: true, researchPapers: true };
  assert.equal(researchAppliesTo('how does a heat pump move heat', web), true);
  assert.equal(researchAppliesTo('what is the capital of Iceland', web), true);
});

test('an off deployment never sends anything, and an unknown one is optimistic', () => {
  assert.equal(researchAppliesTo('any papers on heat pumps', { research: false }), false);
  assert.equal(researchAppliesTo('how does a heat pump move heat', undefined), true);
});

test('a researched reply is labelled from the scope that answered it', () => {
  const web = { research: true, researchWeb: true, researchPapers: true };
  const papers = { research: true, researchWeb: false, researchPapers: true };

  // The deployment that asked was literature-only; it later gains a web index.
  assert.equal(researchLabel({ via: 'research', researchScope: 'papers' }, web), 'papers · cited');
  // And the reverse: an answer from a web deployment outlives the web key.
  assert.equal(researchLabel({ via: 'research', researchScope: 'web' }, papers), 'web research · cited');

  // Conversations stored before the field existed fall back to the old reading,
  // which the chip used at the time the answer was displayed.
  assert.equal(researchLabel({ via: 'research' }, papers), 'papers · cited');
  assert.equal(researchLabel({ via: 'research' }, web), 'web research · cited');
  assert.equal(researchLabel({ via: 'research' }, undefined), 'web research · cited');
});

test('the studio and the Worker agree on what an evidence question is', () => {
  const queries = [
    'how does a heat pump move heat',
    'what is the capital of Iceland?',
    'Is there evidence that lazy loading improves Largest Contentful Paint?',
    'any studies on sleep and memory',
    'summarise the research on heat pumps',
    'what is a systematic review',
    'compare two meta-analyses of statins',
    'how do I cite a doi',
    'what is the weather today',
  ];
  for (const query of queries) {
    assert.equal(isEvidenceQuestion(query), isLiteratureQuery(query), query);
  }
});
