const fs = require('fs/promises');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

function patchBuildGradle(contents) {
  const lineEnding = contents.includes('\r\n') ? '\r\n' : '\n';
  const namespacePattern = /^([ \t]*)namespace[ \t]+(["'])[^"'\r\n]+\2[ \t]*$/m;

  if (namespacePattern.test(contents)) {
    contents = contents.replace(namespacePattern, '$1namespace "com.react"');
  } else {
    const androidBlockPattern = /^([ \t]*android[ \t]*\{)[ \t]*$/m;
    if (!androidBlockPattern.test(contents)) {
      throw new Error('Could not find the android block in the SMS reader Gradle file.');
    }
    contents = contents.replace(
      androidBlockPattern,
      `$1${lineEnding}    namespace "com.react"`,
    );
  }

  return contents.replace(/\bjcenter\s*\(\s*\)/g, 'mavenCentral()');
}

function patchAndroidManifest(contents) {
  const manifestTag = contents.match(/<manifest\b[^>]*>/);
  if (!manifestTag) {
    throw new Error('Could not find the manifest tag in the SMS reader AndroidManifest.xml.');
  }

  const patchedTag = manifestTag[0].replace(/\s+package=(["'])com\.react\1(?=[\s>])/, '');
  return contents.replace(manifestTag[0], patchedTag);
}

function withAndroidSmsFix(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const androidLibraryPath = path.join(
        modConfig.modRequest.projectRoot,
        'node_modules',
        'react-native-get-sms-android',
        'android',
      );
      const buildGradlePath = path.join(androidLibraryPath, 'build.gradle');
      const manifestPath = path.join(androidLibraryPath, 'src', 'main', 'AndroidManifest.xml');

      try {
        const contents = await fs.readFile(buildGradlePath, 'utf8');
        const manifest = await fs.readFile(manifestPath, 'utf8');
        await fs.writeFile(buildGradlePath, patchBuildGradle(contents));
        await fs.writeFile(manifestPath, patchAndroidManifest(manifest));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to patch react-native-get-sms-android Android files: ${detail}`);
      }

      return modConfig;
    },
  ]);
}

module.exports = withAndroidSmsFix;
