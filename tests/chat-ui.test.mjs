import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

const read = (relative) => readFile(new URL(`../${relative}`, import.meta.url), 'utf8');

test('chat studio includes the complete conversation controls', async () => {
  const html = await read('public/index.html');
  const app = await read('public/app.js');

  for (const id of ['newChatBtn', 'historyList', 'transcript', 'composer', 'input', 'send', 'modeSelect', 'micBtn', 'speakBtn', 'editBanner', 'cancelEdit', 'setupCard', 'setupText', 'setupSteps']) {
    assert.match(html, new RegExp(`id="${id}"`), `index.html must keep #${id}`);
  }
  for (const mode of ['chat', 'build', 'code', 'reason']) {
    assert.match(html, new RegExp(`<option value="${mode}"`), `mode option ${mode}`);
  }
  assert.match(html, /class="setup-avatar"/);
  assert.equal(existsSync(new URL('../public/icons/kiln-avatar.svg', import.meta.url)), true);

  // Rename, delete, regenerate, edit and code copy are wired in the client.
  for (const marker of [
    'data-rename-chat',
    'data-delete-chat',
    'data-rename-input',
    'data-save-rename',
    'data-regenerate',
    'data-edit-user',
    'data-copy-code',
    'data-speak',
    'data-stop-speak',
    'function finishRenameChat',
    'function deleteChat',
    'function regenerateReply',
    'function startEditMessage',
    'function cancelEditMessage',
    'function renderSetup',
    'mode: state.mode',
    'npm run model:fetch-gguf',
    'npm run runtime:serve',
  ]) {
    const source = marker.startsWith('npm run') ? html : app;
    assert.ok(source.includes(marker), `missing ${marker}`);
  }

  // Voice controls use the local audio routes only, never a cloud provider.
  for (const marker of ['/api/audio/status', '/api/audio/transcribe', '/api/audio/speak', 'kiln.site.voiceReplies', 'kiln.site.voiceLang', 'function toggleRecording', 'function toggleSpeakReplies', 'function blobToWav']) {
    assert.ok(app.includes(marker), `app.js missing ${marker}`);
  }
  assert.equal(/openai|elevenlabs|google.*speech|azure/i.test(app), false, 'no cloud speech providers in app.js');
});

test('settings page exposes voice and speech controls', async () => {
  const html = await read('public/settings.html');
  const site = await read('public/site.js');
  assert.match(html, /id="voice"/);
  assert.match(html, /data-audio-status/);
  assert.match(html, /data-voice-toggle/);
  assert.match(html, /data-voice-lang/);
  assert.match(html, /not a uniquely trained Kiln voice/);
  assert.match(site, /data-voice-toggle/);
  assert.match(site, /kiln\.site\.voiceLang/);
  assert.match(site, /\/api\/audio\/status/);
});

test('the worker accepts an explicit reply mode while keeping a safe default', async () => {
  const worker = await read('worker/index.js');
  assert.match(worker, /const REPLY_MODES = new Set\(\['chat', 'build', 'code', 'reason'\]\)/);
  assert.match(worker, /function selectedMode\(requested, text\)/);
  assert.match(worker, /buildSystemPrompt\(\{ mode: selectedMode\(body\?\.mode, latest\.content\), customInstructions: customInstructions\(body\) \}\)/);
});
