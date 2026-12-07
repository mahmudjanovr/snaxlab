import assert from 'node:assert/strict'
import test from 'node:test'

import { SITE } from '../src/consts.js'
import { PRODUCTION_SITE_URL, resolveSiteUrl } from '../src/lib/site-url.js'

test('resolveSiteUrl prioritizes explicit SITE_URL over CF_PAGES_URL and URL', () => {
  assert.equal(
    resolveSiteUrl({
      SITE_URL: 'https://custom.snaxlab.blog/',
      CF_PAGES: '1',
      CF_PAGES_BRANCH: 'feat/editor',
      CF_PAGES_URL: 'https://abc123.snaxlab.pages.dev',
      URL: 'https://other.example',
    }),
    'https://custom.snaxlab.blog',
  )
})

test('resolveSiteUrl recognizes CF_PAGES_URL in preview builds and preserves URL compatibility', () => {
  assert.equal(
    resolveSiteUrl({
      CF_PAGES: '1',
      CF_PAGES_BRANCH: 'feat/preview-branch',
      CF_PAGES_URL: 'https://abc123.snaxlab.pages.dev/',
    }),
    'https://abc123.snaxlab.pages.dev',
  )

  assert.equal(
    resolveSiteUrl({
      CF_PAGES_URL: 'https://preview.snaxlab.pages.dev',
    }),
    'https://preview.snaxlab.pages.dev',
  )

  assert.equal(
    resolveSiteUrl({
      URL: 'https://staging.snaxlab.blog/',
    }),
    'https://staging.snaxlab.blog',
  )
})

test('resolveSiteUrl falls back to https://snaxlab.blog and never emits legacy Netlify URL', () => {
  assert.equal(PRODUCTION_SITE_URL, 'https://snaxlab.blog')
  assert.equal(resolveSiteUrl({}), 'https://snaxlab.blog')
  assert.equal(resolveSiteUrl({ SITE_URL: '   ', CF_PAGES_URL: '', URL: '' }), 'https://snaxlab.blog')
  assert.equal(SITE.href, 'https://snaxlab.blog')
  assert.doesNotMatch(resolveSiteUrl({}), /netlify\.app/i)
  assert.doesNotMatch(SITE.href, /netlify\.app/i)
})

test('resolveSiteUrl prevents preview URLs from overriding production canonical URL', () => {
  assert.equal(
    resolveSiteUrl({
      CF_PAGES: '1',
      CF_PAGES_BRANCH: 'main',
      CF_PAGES_URL: 'https://abc123.snaxlab.pages.dev',
    }),
    'https://snaxlab.blog',
  )

  assert.equal(
    resolveSiteUrl({
      ENVIRONMENT: 'production',
      CF_PAGES_URL: 'https://preview-42.snaxlab.pages.dev',
    }),
    'https://snaxlab.blog',
  )

  assert.equal(
    resolveSiteUrl({
      CONTEXT: 'production',
      URL: 'https://deploy-preview-42--snaxlab.netlify.app',
    }),
    'https://snaxlab.blog',
  )
})
