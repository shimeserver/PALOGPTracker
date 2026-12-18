// A mismatched tag would be advertised as an update but rejected by installed clients.
const assert = require('node:assert/strict');
const app = require('../app.json').expo;
const pkg = require('../package.json');
const output = require('../android/app/build/outputs/apk/release/output-metadata.json');
const tag = process.argv[2];
assert.ok(tag, 'Specify the Git tag');
if (/^v\d+\.\d+\.\d+$/.test(tag)) {
  assert.equal(tag, 'v' + pkg.version, 'Git tag must match mobile/package.json');
  assert.equal(app.version, pkg.version, 'Expo version must match mobile/package.json');
  assert.equal(output.applicationId, 'com.palow.palogptracker');
  assert.equal(output.elements.length, 1);
  assert.equal(output.elements[0].versionName, app.version, 'APK versionName does not match');
  assert.equal(output.elements[0].versionCode, app.android.versionCode, 'APK versionCode does not match');
  if (process.env.PREVIOUS_BUILD !== undefined) {
    const previous = Number(process.env.PREVIOUS_BUILD);
    assert.ok(previous > 0 && app.android.versionCode > previous, 'Increase Android versionCode for this release');
  }
}
