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

function patchProjectBuildGradle(contents) {
  const marker = '// Trackyo native CMake staging path';
  if (contents.includes(marker)) return contents;

  const lineEnding = contents.includes('\r\n') ? '\r\n' : '\n';
  const block = [
    marker,
    'gradle.beforeProject { nativeProject ->',
    '  nativeProject.plugins.withId("com.android.base") {',
    '    def nativeAndroid = nativeProject.extensions.findByName("android")',
    '    def nativeCmake = nativeAndroid?.externalNativeBuild?.cmake',
    '    if (nativeCmake != null) {',
    '      nativeCmake.buildStagingDirectory = new File(System.getProperty("user.home"), ".cxx/${nativeProject.name}")',
    '    }',
    '  }',
    '}',
  ].join(lineEnding);

  return `${contents.trimEnd()}${lineEnding}${lineEnding}${block}${lineEnding}`;
}

function setGradleProperty(contents, property, value) {
  const escapedProperty = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const propertyPattern = new RegExp(`^${escapedProperty}=.*$`, 'm');
  const line = `${property}=${value}`;
  if (propertyPattern.test(contents)) {
    return contents.replace(propertyPattern, line);
  }

  const lineEnding = contents.includes('\r\n') ? '\r\n' : '\n';
  return `${contents.trimEnd()}${lineEnding}${line}${lineEnding}`;
}

function patchGradleProperties(contents) {
  const withArchitecture = setGradleProperty(contents, 'reactNativeArchitectures', 'arm64-v8a');
  return setGradleProperty(withArchitecture, 'android.cmakeVersion', '3.31.6');
}

function patchAppBuildGradle(contents) {
  const marker = '// Trackyo local release signing';
  if (contents.includes(marker)) return contents;

  const lineEnding = contents.includes('\r\n') ? '\r\n' : '\n';
  const projectRootPattern = /^def projectRoot = .+$/m;
  if (!projectRootPattern.test(contents)) {
    throw new Error('Could not find the app project root declaration in app/build.gradle.');
  }
  contents = contents.replace(projectRootPattern, `$&${lineEnding}${[
    marker,
    'def trackyoReleaseSigningPropertiesFile = rootProject.file("keystore.properties")',
    'def trackyoReleaseSigningProperties = new Properties()',
    'if (trackyoReleaseSigningPropertiesFile.exists()) {',
    '    trackyoReleaseSigningPropertiesFile.withInputStream { trackyoReleaseSigningProperties.load(it) }',
    '}',
    'def trackyoReleaseSigningConfigured = trackyoReleaseSigningPropertiesFile.exists()',
    '    && ["storeFile", "storePassword", "keyAlias", "keyPassword"].every {',
    '      trackyoReleaseSigningProperties.getProperty(it)?.trim()',
    '    }',
  ].join(lineEnding)}`);

  const signingStart = contents.search(/^[ \t]*signingConfigs[ \t]*\{/m);
  if (signingStart < 0) {
    throw new Error('Could not find signingConfigs in app/build.gradle.');
  }
  const openBrace = contents.indexOf('{', signingStart);
  let depth = 0;
  let closeBrace = -1;
  for (let index = openBrace; index < contents.length; index += 1) {
    if (contents[index] === '{') depth += 1;
    if (contents[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        closeBrace = index;
        break;
      }
    }
  }
  if (closeBrace < 0) {
    throw new Error('Could not find the end of signingConfigs in app/build.gradle.');
  }

  const indent = contents.slice(signingStart).match(/^[ \t]*/)?.[0] ?? '';
  const closeLineStart = contents.lastIndexOf('\n', closeBrace - 1) + 1;
  const releaseSigningBlock = [
    `${indent}    release {`,
    `${indent}        if (trackyoReleaseSigningConfigured) {`,
    `${indent}            storeFile rootProject.file(trackyoReleaseSigningProperties.getProperty("storeFile"))`,
    `${indent}            storePassword trackyoReleaseSigningProperties.getProperty("storePassword")`,
    `${indent}            keyAlias trackyoReleaseSigningProperties.getProperty("keyAlias")`,
    `${indent}            keyPassword trackyoReleaseSigningProperties.getProperty("keyPassword")`,
    `${indent}        }`,
    `${indent}    }`,
  ].join(lineEnding);
  contents = `${contents.slice(0, closeLineStart)}${releaseSigningBlock}${lineEnding}${contents.slice(closeLineStart)}`;

  const buildTypesStart = contents.search(/^[ \t]*buildTypes[ \t]*\{/m);
  const relativeReleaseStart = buildTypesStart < 0
    ? -1
    : contents.slice(buildTypesStart).search(/^[ \t]*release[ \t]*\{/m);
  if (relativeReleaseStart < 0) {
    throw new Error('Could not find the release build type in app/build.gradle.');
  }
  const releaseStart = buildTypesStart + relativeReleaseStart;
  const releaseContents = contents.slice(releaseStart);
  const debugSigningPattern = /(^[ \t]*signingConfig[ \t]+)signingConfigs\.debug/m;
  if (!debugSigningPattern.test(releaseContents)) {
    throw new Error('Could not find the release signing configuration in app/build.gradle.');
  }
  contents = `${contents.slice(0, releaseStart)}${releaseContents.replace(
    debugSigningPattern,
    '$1(trackyoReleaseSigningConfigured ? signingConfigs.release : signingConfigs.debug)',
  )}`;

  const dependenciesPattern = /^[ \t]*dependencies[ \t]*\{/m;
  if (!dependenciesPattern.test(contents)) {
    throw new Error('Could not find dependencies in app/build.gradle.');
  }
  const releaseValidation = [
    'gradle.taskGraph.whenReady { taskGraph ->',
    '    def isReleaseArtifactBuild = taskGraph.allTasks.any { task ->',
    '        task.project == project && ["assembleRelease", "packageRelease", "bundleRelease"].contains(task.name)',
    '    }',
    '    if (isReleaseArtifactBuild && !trackyoReleaseSigningConfigured) {',
    '        throw new GradleException("Release signing is not configured. Create android/keystore.properties with the local signing credentials.")',
    '    }',
    '}',
    '',
  ].join(lineEnding);
  return contents.replace(dependenciesPattern, `${releaseValidation}dependencies {`);
}

function withAndroidSmsFix(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const androidProjectPath = modConfig.modRequest.platformProjectRoot;
      const androidLibraryPath = path.join(
        modConfig.modRequest.projectRoot,
        'node_modules',
        'react-native-get-sms-android',
        'android',
      );
      const buildGradlePath = path.join(androidLibraryPath, 'build.gradle');
      const manifestPath = path.join(androidLibraryPath, 'src', 'main', 'AndroidManifest.xml');
      const projectBuildGradlePath = path.join(androidProjectPath, 'build.gradle');
      const gradlePropertiesPath = path.join(androidProjectPath, 'gradle.properties');
      const appBuildGradlePath = path.join(androidProjectPath, 'app', 'build.gradle');

      try {
        const contents = await fs.readFile(buildGradlePath, 'utf8');
        const manifest = await fs.readFile(manifestPath, 'utf8');
        const projectBuildGradle = await fs.readFile(projectBuildGradlePath, 'utf8');
        const gradleProperties = await fs.readFile(gradlePropertiesPath, 'utf8');
        const appBuildGradle = await fs.readFile(appBuildGradlePath, 'utf8');
        await fs.writeFile(buildGradlePath, patchBuildGradle(contents));
        await fs.writeFile(manifestPath, patchAndroidManifest(manifest));
        await fs.writeFile(projectBuildGradlePath, patchProjectBuildGradle(projectBuildGradle));
        await fs.writeFile(gradlePropertiesPath, patchGradleProperties(gradleProperties));
        await fs.writeFile(appBuildGradlePath, patchAppBuildGradle(appBuildGradle));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to patch Android native build configuration: ${detail}`);
      }

      return modConfig;
    },
  ]);
}

module.exports = withAndroidSmsFix;
