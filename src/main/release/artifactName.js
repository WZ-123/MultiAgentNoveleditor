'use strict';

const packageManifest = require('../../../package.json');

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

function releaseArtifactName(platform, arch, version = packageManifest.version) {
  return `${releaseArtifactPrefix}${version}-${platform}-${arch}${releaseArtifactExtension(platform)}`;
}

function legacyReleaseArtifactName(platform, arch, version = packageManifest.version) {
  const archSuffix = arch === 'x64' ? '' : `-${arch}`;
  if (platform === 'win32') {
    return arch === 'x64' ? `${packageManifest.build.productName} Setup ${version}.exe` : null;
  }
  return `${releaseArtifactPrefix}${version}${archSuffix}${releaseArtifactExtension(platform)}`;
}

function releaseArtifactNames(platform, arch, version = packageManifest.version) {
  return [
    releaseArtifactName(platform, arch, version),
    legacyReleaseArtifactName(platform, arch, version),
  ].filter(Boolean);
}

module.exports = {
  legacyReleaseArtifactName,
  releaseArtifactExtension,
  releaseArtifactName,
  releaseArtifactNames,
  releaseArtifactPrefix,
};
