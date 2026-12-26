'use strict';

// One headless Electron main process, no renderer, shell or listening socket.
const {app, safeStorage} = require('electron');
const path = require('node:path');
const fs = require('node:fs');

function finish(result) {
  // Never include stack traces, raw provider errors, secrets or unparsed output.
  process.stdout.write('COGNIX_RESULT ' + JSON.stringify(result) + '\n', () => app.exit(0));
}

async function run() {
  // The Windows GUI build of Electron has no stdin pipe. Only numeric task
  // data and an optional public connection selector enter this process.
  const request = process.env.COGNIX_DECISION_REQUEST;
  delete process.env.COGNIX_DECISION_REQUEST;
  if (!request || request.length > 16384) return finish({error: 'input'});
  const profile = path.join(app.getPath('appData'), 'CogniX');
  if (!fs.existsSync(path.join(profile, 'providers.json'))) return finish({error: 'profile'});
  app.setName('CogniX');
  app.setPath('userData', profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {consult, ConnectionError} = require('./connection.cjs');
  try {
    const input = JSON.parse(request);
    const reply = await consult(input, profile, safeStorage);
    finish(reply);
  } catch (error) {
    if (error instanceof ConnectionError && error.message === 'reply' && error.format) {
      return finish({error:'reply', format:error.format, tokens:error.tokens});
    }
    finish({error: error instanceof ConnectionError ? error.message : 'profile'});
  }
}

run().catch(() => finish({error: 'runtime'}));
