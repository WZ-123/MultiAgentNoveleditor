'use strict';

const packageManifest = require('../package.json');

const releaseArtifactPrefix = packageManifest.build.productName + '-';

const EXTENSIONS = Object.freeze({
  darwin: '.dmg',
  win32: '.exe',
  linux: '.AppImage',
});

function releaseArtifactExtension(platform) {
  if (!Object.hasOwn(EXTENSIONS, platform)) throw new Error(`unsupported release platform: ${platform}`);
  return EXTENSIONS[platform];
}

function releaseArtifactName(platform, arch) {
  return `${releaseArtifactPrefix}${packageManifest.version}-${platform}-${arch}${releaseArtifactExtension(platform)}`;
}

module.exports = { releaseArtifactExtension, releaseArtifactName, releaseArtifactPrefix };
