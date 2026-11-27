import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import templatesPayload from '../model/templates.js';
import { createTemplates, requestedSections, understandBrief } from '../worker/templates.js';

const pages = createTemplates(templatesPayload);
const corpus = JSON.parse(fs.readFileSync(new URL('../model/corpus.json', import.meta.url), 'utf8'));
const normalise = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

test('a brief builds a complete page with the name and sections it asked for', () => {
  const page = pages.match(
    'Build a landing page for a coffee shop called Ember Roast, with sections for our menu, opening hours and location.',
  );
  assert.ok(page, 'expected a page to be built');
  assert.equal(page.templateId, 'landing');
  assert.match(page.html, /Ember Roast/);
  for (const section of ['Menu', 'Opening Hours', 'Location']) {
    assert.match(page.html, new RegExp(section, 'i'), `missing section: ${section}`);
  }
  assert.doesNotMatch(page.html, /\{\{/, 'a slot was left unfilled');
});

test('software and writing briefs are not turned into pages', () => {
  assert.equal(pages.match('Create a dashboard for tracking warehouse inventory.'), null);
  assert.equal(pages.match('Build a multiplayer card game where players trade cards.'), null);
  assert.equal(pages.match('Build me a mobile app onboarding flow for a banking app.'), null);
  assert.equal(pages.match('Make a PDF invoice generator for my accounting.'), null);
  assert.equal(understandBrief('Make a PDF invoice generator for my accounting.'), null);
  assert.equal(pages.match('Write a blog post about coffee.'), null);
  assert.equal(pages.match('Create a blog post about our new menu.'), null);
});

test('a page type with no taught template becomes a custom page, not a refusal', () => {
  const cases = [
    ['Create an FAQ page for my store.', 'FAQ page', 'FAQ'],
    ['Build a team page for our company.', 'Team page', 'Team'],
    ['Create a services page for our shop.', 'Services page', 'Services'],
    ['Build a brand page for our company.', 'Brand page', 'Brand'],
  ];
  for (const [brief, pageType, section] of cases) {
    const page = pages.match(brief);
    assert.ok(page, `refused: ${brief}`);
    assert.equal(page.templateId, 'custom', `${brief}: template`);
    assert.equal(page.plan.pageType, pageType, `${brief}: page type`);
    assert.deepEqual(page.plan.sections, [section], `${brief}: sections`);
    assert.match(page.html, /^<!doctype html>/i, `${brief}: no doctype`);
    assert.match(page.html, /<\/html>\s*$/i, `${brief}: unfinished html`);
    assert.match(page.html, new RegExp(`<h1[^>]*>${pageType}<\\/h1>`, 'i'), `${brief}: heading`);
    assert.match(page.html, new RegExp(`<h2[^>]*>${section}<\\/h2>`, 'i'), `${brief}: section heading`);
    assert.doesNotMatch(page.html, /\{\{/, `${brief}: unfilled slot`);
  }
});

test('a custom page keeps arbitrary sections and a brief-specific hero', () => {
  const page = pages.match('Build a page with sections for About, Team and Contact.');
  assert.ok(page);
  assert.equal(page.templateId, 'landing');
  assert.deepEqual(page.plan.sections, ['About', 'Team', 'Contact']);
  assert.match(page.html, /<h1[^>]*>Page<\/h1>/);
  const headings = [...page.html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(headings, ['About', 'Team', 'Contact']);
});

test('a proper adjective in a business kind is still understood', () => {
  const page = pages.match('I run a Thai restaurant called Bangkok Table.');
  assert.ok(page, 'expected a restaurant page');
  assert.equal(page.templateId, 'restaurant');
  assert.equal(page.business, 'Bangkok Table');
  assert.equal(page.plan.kind, 'thai restaurant');
});

test('a lowercase introduction still names the business', () => {
  const page = pages.match('Build a site for a coffee roaster called ember.');
  assert.ok(page, 'expected a page');
  assert.equal(page.business, 'Ember');
  assert.equal(page.plan.name, 'Ember');
  assert.equal(page.plan.kind, 'coffee roaster');
});

test('an unseen brief is understood, planned, then built from that plan', () => {
  const cases = [
    {
      brief:
        'We are a bakery called Crumb and Crust. Customers should see our menu, opening hours and where we are.',
      templateId: 'landing',
      name: 'Crumb and Crust',
      kind: 'bakery',
      pageType: 'Landing page',
      sections: ['Menu', 'Opening Hours', 'Location'],
    },
    {
      brief:
        'I run a bike shop called Chain and Cog. I need a homepage that shows repairs, prices and how to find us.',
      templateId: 'landing',
      name: 'Chain and Cog',
      kind: 'bike shop',
      pageType: 'Landing page',
      sections: ['Repairs', 'Prices', 'Location'],
    },
    {
      brief:
        'Make a site for a coffee roaster called Ember. Show the beans, prices, and a way to get in touch.',
      templateId: 'landing',
      name: 'Ember',
      kind: 'coffee roaster',
      pageType: 'Landing page',
      sections: ['Beans', 'Prices', 'Contact'],
    },
    {
      brief:
        'Create a page for a Thai restaurant called Bangkok Table. Diners need the menu, a booking form and directions.',
      templateId: 'restaurant',
      name: 'Bangkok Table',
      kind: 'thai restaurant',
      pageType: 'Restaurant page',
      sections: ['Menu', 'Reservations', 'Location'],
    },
    {
      brief:
        'My name is Ana Ruiz and I photograph weddings. Build me a portfolio with selected work, about me and contact details.',
      templateId: 'portfolio',
      name: 'Ana Ruiz',
      kind: 'photographer',
      pageType: 'Portfolio',
      sections: ['Selected Work', 'About', 'Contact Details'],
    },
  ];

  for (const entry of cases) {
    const page = pages.match(entry.brief);
    assert.ok(page, `refused: ${entry.brief}`);
    assert.equal(page.templateId, entry.templateId, `${entry.name}: template`);
    assert.equal(page.business, entry.name, `${entry.name}: business`);
    assert.equal(page.plan.pageType, entry.pageType, `${entry.name}: page type`);
    assert.equal(page.plan.name, entry.name, `${entry.name}: planned name`);
    assert.equal(page.plan.kind, entry.kind, `${entry.name}: planned kind`);
    assert.deepEqual(page.plan.sections, entry.sections, `${entry.name}: planned sections`);
    assert.match(page.plan.summary, new RegExp(entry.name), `${entry.name}: plan summary`);
    assert.equal(page.plan.steps.length, 5, `${entry.name}: plan steps`);
    assert.match(page.plan.steps[1], new RegExp(entry.name), `${entry.name}: plan target`);
    assert.ok(page.html.includes(entry.name), `${entry.name}: not in the built page`);
    for (const section of entry.sections) {
      assert.ok(page.html.includes(section), `${entry.name}: missing ${section}`);
    }
  }
});

test('natural content words become sections only when the brief names no sections', () => {
  const natural = pages.match('Build a website for a bakery. Menu and opening hours are the important parts.');
  assert.ok(natural, 'expected a page');
  assert.equal(natural.templateId, 'landing');
  assert.deepEqual(natural.plan.sections, ['Menu', 'Opening Hours']);
  const headings = [...natural.html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(headings, ['Menu', 'Opening Hours']);
});

test('every named section carries copy about that business, not placeholder text', () => {
  const page = pages.match(
    'Build a website for my bakery called Crumb and Crust with About, Menu, Hours and Contact sections.',
  );
  assert.ok(page, 'expected a page');
  assert.deepEqual(page.sections, ['About', 'Menu', 'Hours', 'Contact']);

  const blocks = page.html.match(/<section[\s\S]*?<\/section>/g) || [];
  const named = blocks.filter((block) => /id="brief-section-\d+"/.test(block));
  assert.equal(named.length, 4, 'expected one section per named topic');
  for (const block of named) {
    assert.match(block, /Crumb and Crust/, 'a section does not name the business');
  }
  assert.doesNotMatch(page.html, /Tell visitors about|added from your brief|Section content|\{\{/i);
  assert.match(page.html, /Crumb and Crust is a bakery/);
});

test('a section brief without a business name still gets specific copy', () => {
  const page = pages.match('Build a website for a bakery with About, Menu and Hours sections.');
  assert.ok(page, 'expected a page');
  assert.deepEqual(page.sections, ['About', 'Menu', 'Hours']);
  const blocks = page.html.match(/<section[\s\S]*?<\/section>/g) || [];
  const named = blocks.filter((block) => /id="brief-section-\d+"/.test(block));
  assert.equal(named.length, 3);
  for (const block of named) {
    assert.match(block, /the bakery/, 'copy does not refer to the business asked for');
  }
  assert.doesNotMatch(page.html, /Tell visitors about|added from your brief|\{\{/i);
});

const BANNED = /Your site|Your Company|Quality service you can trust|We deliver exceptional results|Let's talk|\blorem ipsum\b/i;

for (const file of ['../eval/briefs.json', '../eval/briefs-v2.json']) {
  test(`every section-naming brief in ${file} gets exactly its sections and no filler`, () => {
    const { cases } = JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
    for (const entry of cases.filter((row) => row.domain === 'in')) {
      const page = pages.match(entry.brief);
      assert.ok(page, `${entry.id}: refused`);
      assert.doesNotMatch(page.html, BANNED, `${entry.id}: shows filler or a stand-in name`);
      const expected = requestedSections(entry.brief);
      if (!expected.length) continue;
      const headings = [...page.html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g)].map(
        (match) => match[1],
      );
      assert.deepEqual(headings, expected, `${entry.id}: headings`);
      const nav = (page.html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
      const links = [...nav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
      assert.deepEqual(links, expected, `${entry.id}: nav`);
      assert.match(page.html, /<h1[^>]*>[^<]+<\/h1>/, `${entry.id}: no heading`);
    }
  });
}

test('section-naming briefs on portfolio, product and blog pages get the same treatment', () => {
  const briefs = [
    'Build a portfolio page for a photographer named Ana Ruiz with Work, About and Contact sections.',
    'Make a product page for a ceramic mug by Clay Studio with Details, Delivery and Care sections.',
    'Create a blog page for a gardening site with Posts, Topics and Subscribe sections.',
  ];
  for (const brief of briefs) {
    const page = pages.match(brief);
    assert.ok(page, `refused: ${brief}`);
    const expected = requestedSections(brief);
    assert.ok(expected.length, 'test brief names no sections');
    const headings = [...page.html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g)].map(
      (match) => match[1],
    );
    assert.deepEqual(headings, expected, `headings for: ${brief}`);
    const nav = (page.html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
    const links = [...nav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
    assert.deepEqual(links, expected, `nav for: ${brief}`);
    assert.doesNotMatch(page.html, BANNED, `filler for: ${brief}`);
  }
});

test('a sections-only brief with no business at all still builds', () => {
  const page = pages.match('Build a website with sections for About, Services and Prices.');
  assert.ok(page, 'expected a page');
  assert.equal(page.templateId, 'landing');
  assert.equal(page.business, 'Website');
  assert.match(page.html, /<h1[^>]*>Website<\/h1>/);
  const named = (page.html.match(/<section[\s\S]*?<\/section>/g) || []).filter((block) =>
    /brief-section/.test(block),
  );
  assert.equal(named.length, 3);
  assert.match(page.html, /Prices, so they can be compared/);
  assert.doesNotMatch(page.html, /Your site|Tell visitors about|added from your brief|\{\{/i);
});

test('section copy claims only what the composed page actually shows', () => {
  const page = pages.match(
    'Build a website for Crumb and Crust bakery with Contact, Menu, Prices and Opening Hours sections.',
  );
  assert.ok(page, 'expected a page');
  assert.deepEqual(page.sections, ['Contact', 'Menu', 'Prices', 'Opening Hours']);
  assert.match(page.html, /Get in touch with Crumb and Crust/);
  assert.match(page.html, /Everything on the menu at Crumb and Crust/);
  assert.match(page.html, /Prices at Crumb and Crust/);
  assert.match(page.html, /Opening hours at Crumb and Crust/);
  // The copy is written as page copy, not as a description of the section.
  assert.doesNotMatch(page.html, /This section covers/i);
  assert.doesNotMatch(
    page.html,
    /contact form on this page|listed here|shown here|set out here|kept here|collected here|posted here|each entry|subscribers hear/i,
  );
  // "Say what you need" is backed by the form that is now on the contact
  // section; nothing else points at markup the page does not render.
  assert.equal((page.html.match(/<form\b/gi) || []).length, 1);
  const contact = page.html.split('<section id="brief-section-1"')[1].split('</section>')[0];
  assert.match(contact, /<form id="contact-form" method="post"/);
  assert.doesNotMatch(page.html, /<ul\b|<ol\b|<table\b/i);
});

test('a no-name brief is headed by its business kind or the page it asked for', () => {
  const website = pages.match('Build a website with sections for Menu and Opening Hours.');
  assert.ok(website);
  assert.equal(website.business, 'Website');
  assert.match(website.html, /<h1[^>]*>Website<\/h1>/);
  assert.doesNotMatch(website.html, /Your site|Menu, Opening Hours<\/h1>/i);

  const kind = pages.match('Build a restaurant page with sections for Menu and Hours.');
  assert.ok(kind);
  assert.match(kind.html, /<h1[^>]*>Restaurant<\/h1>/);

  const pricing = pages.match('Build a pricing page with sections for Plans and Questions.');
  assert.ok(pricing);
  assert.match(pricing.html, /<h1[^>]*>Pricing page<\/h1>/);

  const landing = pages.match('Build a landing page with sections for Menu and Hours.');
  assert.ok(landing);
  assert.match(landing.html, /<h1[^>]*>Landing page<\/h1>/);
});

test('a named-section page has a nav of exactly those sections, in order, and a brief-specific hero', () => {
  const page = pages.match(
    'Build a website for my bakery called Crumb and Crust with About, Menu, Hours and Contact sections.',
  );
  assert.ok(page);
  const nav = (page.html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  const links = [...nav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
  assert.deepEqual(links, ['About', 'Menu', 'Hours', 'Contact']);
  assert.match(page.html, /<h1[^>]*>Crumb and Crust<\/h1>/);
  assert.match(page.html, /class="tagline">Crumb and Crust is a bakery, with About, Menu, Hours and Contact\.</);
  assert.doesNotMatch(
    page.html,
    /Quality service you can trust|We deliver exceptional|Let's talk|href="#(?:services|about|contact)"/i,
  );
});

test('a website brief with no sections gets a brief-specific hero and no template filler', () => {
  const page = pages.match('Build a website for a florist called Wild Stem.');
  assert.ok(page);
  assert.match(page.html, /<h1[^>]*>Wild Stem<\/h1>/);
  assert.match(page.html, /class="tagline">Wild Stem is a florist\.</);
  assert.doesNotMatch(page.html, /Quality service you can trust|We deliver exceptional|Let's talk/i);
  assert.doesNotMatch(page.html, /<nav/i);
  assert.ok(page.sections.length >= 1, 'expected the page to have content sections');
});

test('a plain website brief builds the landing page', () => {
  const page = pages.match('Build a website for a bakery called Crumb and Crust.');
  assert.ok(page, 'expected a page for a plain website brief');
  assert.equal(page.templateId, 'landing');
  assert.match(page.html, /Crumb and Crust/);
});

test('a landing page with no named sections composes features, about and a contact form', () => {
  const page = pages.match('Build a website for a florist called Wild Stem.');
  assert.ok(page);
  assert.deepEqual(page.sections, ['Features', 'About', 'Contact']);
  assert.equal(page.contactForm, true);

  // The features section argues the case in the brief's own voice and names
  // the business. It is not a description of itself ("This section covers…")
  // and it invents no service, price or promise.
  assert.match(page.html, /What Wild Stem takes on/);
  assert.doesNotMatch(page.html, /This section|This page covers|in this section/i);

  // The call to action targets the contact section that is actually rendered.
  // It is a button because an in-page anchor navigates the sandboxed preview
  // frame away from the page.
  const cta = page.html.match(/<button[^>]*data-target="(brief-section-\d+)"[^>]*>Start a conversation<\/button>/);
  assert.ok(cta, 'expected a call to action on the features section');
  assert.match(page.html, new RegExp(`id="${cta[1]}"`), 'the call to action points at a missing section');
  assert.doesNotMatch(page.html, /href="#brief-section/, 'in-page anchors blank the sandboxed preview');

  // The contact section carries a real, labelled form.
  assert.match(page.html, /<form id="contact-form" method="post"/);
  assert.doesNotMatch(page.html, /<form[^>]*action=/, 'the form must not post to a page that does not exist');
  for (const field of ['name', 'email', 'message']) {
    assert.match(page.html, new RegExp(`<label for="contact-${field}"`), `missing label: ${field}`);
    assert.match(page.html, new RegExp(`id="contact-${field}"`), `missing field: ${field}`);
  }
  assert.equal((page.html.match(/\brequired\b/g) || []).length, 3);
});

test('a brief that lists what it offers fills the features section with those items', () => {
  const brief = 'Build a website for a coffee shop offering espresso, pour-over and beans.';
  const page = pages.match(brief);
  assert.ok(page);
  assert.deepEqual(page.sections, ['Features', 'About', 'Contact']);

  const features = page.html.split('<section id="brief-section-1"')[1].split('</section>')[0];
  const items = [...features.matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map((match) => match[1]);
  assert.deepEqual(items, ['Espresso', 'Pour-over', 'Beans']);

  // No invented claims: every item is the brief's own words, capitalised.
  for (const item of items) {
    assert.ok(brief.toLowerCase().includes(item.toLowerCase()), `invented item: ${item}`);
  }
  // The paragraph is the fallback, not something that sits beside the items.
  assert.doesNotMatch(features, /What the business takes on/);
  // The call to action still follows the items.
  assert.match(features, /data-target="brief-section-3"[^>]*>Start a conversation</);
});

test('the features section keeps its paragraph when the brief lists nothing usable', () => {
  const fallbacks = [
    'Build a website for a florist called Wild Stem.',
    'Build a website for a florist offering wedding flowers.',
    'Build me a website.',
  ];

  for (const brief of fallbacks) {
    const page = pages.match(brief);
    assert.ok(page, `refused: ${brief}`);
    assert.doesNotMatch(page.html, /<li[^>]*>/, `${brief}: invented features`);
    assert.match(page.html, /What (?:Wild Stem|the business) takes on/, `${brief}: lost the paragraph`);
  }

  // Section names in the brief are page structure, not things on offer.
  const named = pages.match('Build a website for a bakery with About, Menu and Contact sections.');
  assert.ok(named);
  assert.doesNotMatch(named.html, /<li[^>]*>/);
  assert.equal(named.contactForm, true);
});

test('a brief that lists more than three things gets three items', () => {
  const page = pages.match(
    'Build a website for a coffee shop offering espresso, pour-over, beans and brewing gear.',
  );
  assert.ok(page);
  const items = [...page.html.matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map((match) => match[1]);
  assert.deepEqual(items, ['Espresso', 'Pour-over', 'Beans'], 'only three items are shown');
});

test('a composed page only gets the extras its sections call for', () => {
  const noContact = pages.match('Build a website for a bakery called Crumb and Crust with Menu and Hours sections.');
  assert.ok(noContact);
  assert.equal(noContact.sections.includes('Contact'), false);
  assert.equal(noContact.contactForm, false);
  assert.doesNotMatch(noContact.html, /<form|Start a conversation/);

  const namedContact = pages.match('Build a website for a bakery with Menu and Contact sections.');
  assert.ok(namedContact);
  assert.equal(namedContact.contactForm, true);
  assert.match(namedContact.html, /<form id="contact-form" method="post"/);

  // A taught page keeps exactly the markup it was written with.
  const pricing = pages.match('Build a pricing page for a design studio called Fold.');
  assert.ok(pricing);
  assert.equal(pricing.contactForm, false);
  assert.doesNotMatch(pricing.html, /<form/);
});

test('the plan sections, summary and steps match the page that is actually built', () => {
  const cases = [
    {
      brief: 'Build a website for a bakery called Crumb and Crust.',
      expected: ['Features', 'About', 'Contact'],
    },
    {
      brief: 'Make a product page for a ceramic mug by Clay Studio.',
      expected: ['Ceramic Mug'],
    },
  ];

  for (const entry of cases) {
    const page = pages.match(entry.brief);
    assert.ok(page, `refused: ${entry.brief}`);

    const headings = [
      ...page.html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g),
    ].map((match) => match[1]);

    assert.deepEqual(page.plan.sections, entry.expected, `${entry.brief}: planned sections`);
    assert.deepEqual(page.sections, entry.expected, `${entry.brief}: returned sections`);
    assert.deepEqual(headings, entry.expected, `${entry.brief}: rendered sections`);
    for (const section of entry.expected) {
      assert.match(page.plan.summary, new RegExp(section, 'i'), `${entry.brief}: summary omits ${section}`);
      assert.match(page.plan.steps[2], new RegExp(section, 'i'), `${entry.brief}: steps omit ${section}`);
    }
    assert.doesNotMatch(
      page.plan.steps[2],
      /without inventing content/i,
      `${entry.brief}: steps claim there are no sections`,
    );
  }
});

test('the hero and nav follow the brief and the sections it names', () => {
  const bakery = pages.match(
    'Build a website for Crumb and Crust bakery. Include a menu, reservations and opening hours.',
  );
  assert.ok(bakery, 'expected a page');
  assert.equal(bakery.templateId, 'landing');
  assert.match(
    bakery.html,
    /<p class="tagline">Crumb and Crust is a bakery, with Menu, Reservations and Opening Hours\.<\/p>/,
  );
  const bakeryNav = (bakery.html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  const bakeryLinks = [...bakeryNav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
  assert.deepEqual(bakeryLinks, ['Menu', 'Reservations', 'Opening Hours']);
  assert.doesNotMatch(bakery.html, /Quality service you can trust|>Services<\/a>/i);

  const noName = pages.match('Build a bakery website with a menu and opening hours.');
  assert.ok(noName, 'expected a page for a business-first brief');
  assert.equal(noName.templateId, 'landing');
  assert.match(noName.html, /<p class="tagline">A bakery, with Menu and Opening Hours\.<\/p>/);
  const noNameNav = (noName.html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  const noNameLinks = [...noNameNav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
  assert.deepEqual(noNameLinks, ['Menu', 'Opening Hours']);

  const noSections = pages.match('Build a website for a bakery called Crumb and Crust.');
  assert.ok(noSections, 'expected a page for a brief with no sections');
  assert.match(noSections.html, /<p class="tagline">Crumb and Crust is a bakery\.<\/p>/);
  assert.doesNotMatch(noSections.html, /<nav/i);
  assert.doesNotMatch(noSections.html, /Quality service you can trust|>Services<\/a>/i);

  const bare = pages.match('Build a website for a bakery.');
  assert.ok(bare, 'expected a page for a bakery with no name and no sections');
  assert.match(bare.html, /<p class="tagline">A bakery\.<\/p>/);
  assert.doesNotMatch(bare.html, /<nav/i);
});

test('section words in a website brief do not choose the page type', () => {
  const page = pages.match(
    'Build a website for Crumb and Crust bakery. Include a menu, reservations and opening hours.',
  );
  assert.ok(page, 'expected a page');
  assert.equal(page.templateId, 'landing', 'the menu must not turn a bakery website into a restaurant page');
  assert.deepEqual(page.sections, ['Menu', 'Reservations', 'Opening Hours']);
  assert.match(page.html, /Crumb and Crust/);

  const businessFirst = pages.match('Build a bakery website with a menu and opening hours.');
  assert.ok(businessFirst, 'expected a page for a business-first website brief');
  assert.equal(businessFirst.templateId, 'landing');
  assert.deepEqual(businessFirst.sections, ['Menu', 'Opening Hours']);
});

test('unknown page types keep their own name and are not relabelled as landing pages', () => {
  const page = pages.match('Create an FAQ page for my store.');
  assert.ok(page);
  assert.equal(page.templateId, 'custom');
  assert.equal(page.plan.pageType, 'FAQ page');
  assert.equal(page.plan.sections.includes('FAQ'), true);

  const bakery = pages.match('Build a bakery website with a menu and opening hours.');
  assert.ok(bakery, 'the bakery website exception should still build');
  assert.equal(bakery.templateId, 'landing');
});

test('a question about building a page stays a question', () => {
  assert.equal(pages.match('How do I build a landing page?'), null);
  assert.equal(pages.match('What should a good pricing page include?'), null);
});

test('every taught template is a complete, self-contained page', () => {
  const { templates } = templatesPayload;
  assert.ok(templates.length >= 8, 'expected at least 8 taught templates');
  for (const template of templates) {
    assert.match(template.html, /^<!doctype html>/i, `${template.id}: no doctype`);
    assert.match(template.html, /<\/html>\s*$/i, `${template.id}: unfinished html`);
    assert.doesNotMatch(template.html, /<script/i, `${template.id}: contains a script`);
    assert.doesNotMatch(
      template.html,
      /<link\b|src\s*=\s*["']https?:|@import\s+url\(\s*["']?https?:/i,
      `${template.id}: loads an external resource`,
    );
    assert.match(template.html, /@media/, `${template.id}: no responsive rules`);
    for (const slot of ['{{business}}', '{{tagline}}', '{{accent}}', '{{accent_soft}}', '<!--SECTIONS-->']) {
      assert.ok(template.html.includes(slot), `${template.id}: missing slot ${slot}`);
    }
    assert.ok(template.phrasings.length >= 3, `${template.id}: too few phrasings`);
  }
});

test('template phrasings stay out of the memory corpus', () => {
  const prompts = new Set(corpus.map((pair) => normalise(pair.prompt)));
  for (const template of templatesPayload.templates) {
    for (const phrasing of template.phrasings) {
      assert.ok(!prompts.has(normalise(phrasing)), `template phrasing became a memory: ${phrasing}`);
    }
  }
});
