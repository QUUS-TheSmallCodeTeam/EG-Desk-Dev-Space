// Regression tests for %3F-encoded sensitive query parameters inside URL pathname
// in EGDeskScreenshotMask.isSensitivePreviewUrl and EGDeskSurfaceState landmarkSafeFavicon.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

function landmarkFavicon(faviconUrl) {
  return SurfaceState.buildCardLandmarkModel({
    kind: 'browser',
    title: 'Docs',
    host: 'docs.example.test',
    faviconUrl,
    sensitive: false,
  }).faviconUrl;
}

test('EGDeskScreenshotMask blocks %3F-encoded sensitive queries inside URL pathname (1x..4x encoding)', () => {
  const blockedUrls = [
    'https://docs.example.test/view%3Fcode=sample_1',
    'https://docs.example.test/view%3fstate=sample_2',
    'https://docs.example.test/view%3Fsession=sample_3',
    'https://docs.example.test/view%3Fsid=sample_4',
    'https://docs.example.test/view%3Ftoken=sample_5',
    'https://docs.example.test/view%3Ffoo=1%26code=sample_6',
    'https://docs.example.test/view%3Ffoo=1%26access_token=sample_7',
    'https://docs.example.test/view%3FCODE=sample_8',
    'https://docs.example.test/view%3F%73ession=sample_9',
    'https://docs.example.test/view%253Fcode=sample_10',
    'https://docs.example.test/view%25253Fstate=sample_11',
    'https://docs.example.test/view%2525253Fsession=sample_12',
    'https://docs.example.test/view%253Ffoo%253D1%2526sid%253Dsample_13',
  ];

  for (const url of blockedUrls) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), true, `must classify sensitive URL: ${url}`);
    const policy = ScreenshotMask.previewThumbnailPolicy({ url });
    assert.equal(policy.allowSnapshot, false, `policy must deny snapshot: ${url}`);
    assert.equal(policy.sensitive, true, `policy must mark sensitive: ${url}`);
    assert.equal(policy.reason, 'sensitive-url', `policy reason for ${url}`);
  }
});

test('EGDeskSurfaceState landmarkSafeFavicon blocks %3F-encoded sensitive queries inside favicon pathname (1x..4x encoding)', () => {
  const blockedFavicons = [
    'https://docs.example.test/favicon.ico%3Fcode=sample_1',
    'https://docs.example.test/favicon.ico%3fstate=sample_2',
    'https://docs.example.test/favicon.ico%3Fsession=sample_3',
    'https://docs.example.test/favicon.ico%3Fsid=sample_4',
    'https://docs.example.test/favicon.ico%3Ftoken=sample_5',
    'https://docs.example.test/favicon.ico%3Fv=2%26code=sample_6',
    'https://docs.example.test/favicon.ico%3FCODE=sample_7',
    'https://docs.example.test/favicon.ico%253Fstate=sample_8',
    'https://docs.example.test/favicon.ico%25253Fsession=sample_9',
    'https://docs.example.test/favicon.ico%2525253Fcode=sample_10',
    'https://docs.example.test/favicon.ico%253Fv%253D2%2526sid%253Dsample_11',
  ];

  for (const fav of blockedFavicons) {
    assert.equal(landmarkFavicon(fav), '', `must block unsafe favicon: ${fav}`);
  }
});

test('Benign URLs and paths (including non-sensitive %3F query params) remain allowed without false positives', () => {
  const allowedUrls = [
    'https://en.wikipedia.org/wiki/Spatial_memory',
    'https://developer.mozilla.org/en-US/docs/Web/API/URL',
    'https://docs.example.test/manual/guide.html?page=2&tab=overview',
    'https://docs.example.test/manual%3Fpage=2&tab=overview',
    'https://docs.example.test/manual%3Fv=1%26lang=en',
    'https://docs.example.test/files/report-2026%3F',
  ];

  for (const url of allowedUrls) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), false, `must allow benign URL: ${url}`);
    const policy = ScreenshotMask.previewThumbnailPolicy({ url });
    assert.equal(policy.allowSnapshot, true, `policy must allow benign URL: ${url}`);
    assert.equal(policy.sensitive, false, `policy must not mark benign URL sensitive: ${url}`);
  }

  const allowedFavicons = [
    'https://developer.mozilla.org/favicon.ico',
    'https://docs.example.test/assets/icon.png?v=3&size=32',
    'https://docs.example.test/favicon.ico%3Fv=2',
    'https://docs.example.test/icons/app.webp%3Fsize=64%26theme=light',
    'https://docs.example.test/favicon.ico%3F',
  ];

  for (const fav of allowedFavicons) {
    assert.equal(landmarkFavicon(fav), fav, `must allow benign favicon: ${fav}`);
  }
});
