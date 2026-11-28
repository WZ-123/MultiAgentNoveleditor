'use strict';

const { createHash } = require('node:crypto');
const { roleplayProfileInstructions } = require('../../domain/roleplayProfiles.mjs');
const actionBeats = require('./roleplayActionBeats');
const agency = require('./roleplayAgency');
const dependencies = require('./roleplayDependencies');

// Explicit checkpoint repair can request the narrative prompt set. New sessions
// and ordinary replay use the version attached to the scene.
function instructionSnapshot(session, promptVersion = session.protocolVersion) {
  const prompts = promptVersion >= 7 ? require('./roleplayNarrativePrompts')
    : promptVersion >= 6 ? require('./roleplayAutonomyPrompts') : require('./roleplayPrompts');
  const snapshot = {};
  for (const [identity, text] of Object.entries(prompts)) {
    const profile = identity === 'actor' ? roleplayProfileInstructions(session.roleplayProfile) : '';
    const combined = text + profile + actionBeats.instructionSuffix(session, identity)
      + agency.instructionSuffix(session, identity) + dependencies.instructionSuffix(session, identity);
    snapshot[identity] = agency.prompt(session, identity, combined);
  }
  const instructionVersion = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { instructionSnapshot: snapshot, instructionVersion };
}

module.exports = { instructionSnapshot };
