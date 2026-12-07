import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

import { AdminApiError } from '../src/lib/admin/api-client.js'
import {
  MEDIA_PAGE_LIMIT,
  confirmDeleteMedia,
  createInitialMediaState,
  formatBytes,
  isImageMediaItem,
  loadMediaList,
  mediaReducer,
  normalizeMediaListPayload,
  uploadMediaFile,
} from '../src/lib/admin/media-state.js'

function createStore() {
  let state = createInitialMediaState()
  const dispatch = (action) => {
    state = mediaReducer(state, action)
  }
  return { getState: () => state, dispatch }
}

async function importMediaComponents(tempDir) {
  await writeFile(
    path.join(tempDir, 'PostEditorView.mjs'),
    'export default function PostEditorView() { return null }\n',
    'utf8',
  )
  const postsPath = new URL('../src/components/admin/PostsView.jsx', import.meta.url)
  const postsSrc = await readFile(postsPath, 'utf8')
  const postsTranspiled = ts.transpileModule(postsSrc, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    fileName: 'PostsView.jsx',
  })
  const postsOut = path.join(tempDir, 'PostsView.mjs')
  await writeFile(
    postsOut,
    postsTranspiled.outputText.replace(
      /from\s+['"](\.[^'"]+)['"]/g,
      (_, rel) =>
        rel === './PostEditorView.jsx'
          ? `from './PostEditorView.mjs'`
          : `from '${new URL(rel, postsPath).href}'`,
    ),
    'utf8',
  )

  const loadComponent = async (relUrl, fileName) => {
    const absPath = new URL(relUrl, import.meta.url)
    const src = await readFile(absPath, 'utf8')
    const transpiled = ts.transpileModule(src, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      fileName,
    })
    const rewritten = transpiled.outputText.replace(
      /from\s+['"](\.[^'"]+)['"]/g,
      (full, rel) => {
        if (rel === './PostsView.jsx') return `from './PostsView.mjs'`
        return `from '${new URL(rel, absPath).href}'`
      },
    )
    const outFile = path.join(tempDir, fileName.replace('.jsx', '.mjs'))
    await writeFile(outFile, rewritten, 'utf8')
    return import(pathToFileURL(outFile).href)
  }

  const mediaViewMod = await loadComponent('../src/components/admin/MediaView.jsx', 'MediaView.jsx')
  const pickerMod = await loadComponent(
    '../src/components/admin/MediaPickerModal.jsx',
    'MediaPickerModal.jsx',
  )

  return { ...mediaViewMod, ...pickerMod }
}

test('media-state normalizes payloads, formats bytes, and handles cursor pagination and stale responses', async () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(1048576), '1.00 MB')

  assert.throws(() => normalizeMediaListPayload({ ok: true, items: 'bad' }))

  const store = createStore()
  const calls = []
  const api = {
    listMedia: async (params) => {
      calls.push(params)
      if (!params.cursor) {
        return {
          ok: true,
          items: [
            {
              key: 'uploads/2026/12/a.png',
              url: 'https://media.snaxlab.blog/uploads/2026/12/a.png',
              size: 4096,
              mimeType: 'image/png',
              originalName: 'a.png',
            },
            {
              key: 'uploads/2026/12/doc.bin',
              url: 'https://media.snaxlab.blog/uploads/2026/12/doc.bin',
              size: 1024,
              mimeType: 'application/octet-stream',
              originalName: 'doc.bin',
            },
          ],
          cursor: 'cur-2',
          truncated: true,
        }
      }
      return {
        ok: true,
        items: [
          // Duplicate key from page 1 should be deduplicated
          { key: 'uploads/2026/12/a.png', url: 'https://media.snaxlab.blog/uploads/2026/12/a.png', size: 4096, mimeType: 'image/png' },
          { key: 'uploads/2026/12/b.webp', url: 'https://media.snaxlab.blog/uploads/2026/12/b.webp', size: 8192, mimeType: 'image/webp' },
        ],
        cursor: null,
        truncated: false,
      }
    },
  }

  await loadMediaList(api, store.dispatch, { q: 'cover' })
  assert.deepEqual(calls[0], { limit: MEDIA_PAGE_LIMIT, cursor: undefined, q: 'cover' })
  assert.equal(store.getState().status, 'success')
  assert.equal(store.getState().items.length, 2)
  assert.equal(store.getState().items[0].isImage, true)
  assert.equal(store.getState().items[1].isImage, false)
  assert.equal(store.getState().cursor, 'cur-2')
  assert.equal(store.getState().truncated, true)

  // Stale response must be ignored
  const staleRes = await loadMediaList(
    { listMedia: async () => ({ ok: true, items: [], cursor: null, truncated: false }) },
    store.dispatch,
    { q: 'stale' },
    { isStale: () => true },
  )
  assert.equal(staleRes.stale, true)
  assert.equal(store.getState().items.length, 2)

  // Load more appends and deduplicates
  await loadMediaList(api, store.dispatch, { cursor: 'cur-2', append: true })
  assert.equal(store.getState().items.length, 3)
  assert.equal(store.getState().truncated, false)
  assert.equal(store.getState().cursor, null)
})

test('uploadMediaFile tracks progress, handles cancellation, prepends uploaded media, and handles 401', async () => {
  const store = createStore()
  const file = new File([new Uint8Array([1, 2, 3])], 'hero.png', { type: 'image/png' })

  const res = await uploadMediaFile(
    {
      uploadMedia: async ({ onProgress }) => {
        onProgress({ loaded: 50, total: 100, percent: 50 })
        onProgress({ loaded: 100, total: 100, percent: 100 })
        return {
          ok: true,
          media: {
            key: 'uploads/2026/12/hero.png',
            url: 'https://media.snaxlab.blog/uploads/2026/12/hero.png',
            size: 3,
            mimeType: 'image/png',
            originalName: 'hero.png',
          },
        }
      },
    },
    store.dispatch,
    { file, alt: 'Hero' },
  )

  assert.equal(res.ok, true)
  assert.equal(store.getState().status, 'success')
  assert.equal(store.getState().items[0].key, 'uploads/2026/12/hero.png')
  assert.equal(store.getState().upload.isUploading, false)
  assert.match(store.getState().notice, /Uploaded/)

  // Upload cancellation
  const abortRes = await uploadMediaFile(
    {
      uploadMedia: async () => {
        throw new AdminApiError(0, 'UPLOAD_ABORTED', 'Media upload was aborted.')
      },
    },
    store.dispatch,
    { file },
  )
  assert.equal(abortRes.aborted, true)
  assert.equal(store.getState().upload.isUploading, false)
  assert.equal(store.getState().notice, 'Upload cancelled.')

  // 401 during upload
  let expired = false
  const unauthRes = await uploadMediaFile(
    {
      uploadMedia: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store.dispatch,
    { file },
    {
      onSessionExpired: () => {
        expired = true
      },
    },
  )
  assert.equal(unauthRes.unauthorized, true)
  assert.equal(expired, true)
})

test('confirmDeleteMedia sends confirm: true, handles 409 MEDIA_IN_USE, 401, and empty state', async () => {
  const store = createStore()
  store.dispatch({
    type: 'LOAD_SUCCESS',
    payload: {
      items: [
        {
          key: 'uploads/2026/12/used.png',
          url: 'https://media.snaxlab.blog/uploads/2026/12/used.png',
          size: 100,
          mimeType: 'image/png',
          isImage: true,
        },
      ],
      cursor: null,
      truncated: false,
    },
  })

  // 409 MEDIA_IN_USE
  const inUseRes = await confirmDeleteMedia(
    {
      deleteMedia: async () => {
        throw new AdminApiError(409, 'MEDIA_IN_USE', 'Referenced by post.', {
          references: ['src/content/blog/1984-uzb.mdx'],
        })
      },
    },
    store.dispatch,
    { item: store.getState().items[0] },
  )
  assert.equal(inUseRes.inUse, true)
  assert.deepEqual(store.getState().inUseConflict.references, ['src/content/blog/1984-uzb.mdx'])
  assert.equal(store.getState().items.length, 1)

  // Successful delete removes item and transitions to empty
  const delCalls = []
  const delRes = await confirmDeleteMedia(
    {
      deleteMedia: async (key, body) => {
        delCalls.push({ key, body })
        return { ok: true, deleted: key }
      },
    },
    store.dispatch,
    { item: store.getState().items[0] },
  )
  assert.equal(delRes.ok, true)
  assert.deepEqual(delCalls[0], { key: 'uploads/2026/12/used.png', body: { confirm: true } })
  assert.equal(store.getState().status, 'empty')
  assert.equal(store.getState().items.length, 0)
})

test('MediaView and MediaPickerModal render accessible states, progress, MEDIA_IN_USE, and lock guards', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-media-ui-'))
  try {
    const { MediaContent, default: MediaPickerModal, MediaPickerContent } =
      await importMediaComponents(tempDir)

    const baseState = createInitialMediaState()
    const viewHtml = renderToStaticMarkup(
      React.createElement(MediaContent, {
        state: {
          ...baseState,
          status: 'success',
          items: [
            {
              key: 'uploads/2026/12/a.png',
              url: 'https://media.snaxlab.blog/uploads/2026/12/a.png',
              size: 2048,
              mimeType: 'image/png',
              uploadedAt: '2026-12-06T00:00:00Z',
              alt: 'Cover',
              originalName: 'a.png',
              isImage: true,
            },
            {
              key: 'uploads/2026/12/raw.bin',
              url: 'https://media.snaxlab.blog/uploads/2026/12/raw.bin',
              size: 512,
              mimeType: 'application/octet-stream',
              originalName: 'raw.bin',
              isImage: false,
            },
          ],
          upload: {
            isUploading: true,
            percent: 45,
            loaded: 45,
            total: 100,
            fileName: 'new.webp',
            error: null,
          },
          inUseConflict: {
            key: 'uploads/2026/12/a.png',
            message: 'Referenced by post.',
            references: ['src/content/blog/1984-uzb.mdx'],
          },
          deleteTarget: {
            key: 'uploads/2026/12/a.png',
            originalName: 'a.png',
          },
        },
        searchInput: '',
        altInput: '',
        captionInput: '',
        copiedKey: null,
        isDragging: false,
        onSearchInputChange: () => {},
        onSearchSubmit: (e) => e.preventDefault(),
        onClearSearch: () => {},
        onAltInputChange: () => {},
        onCaptionInputChange: () => {},
        onFileSelected: () => {},
        onDragOver: () => {},
        onDragLeave: () => {},
        onDrop: () => {},
        onCancelUpload: () => {},
        onRefresh: () => {},
        onLoadMore: () => {},
        onCopyUrl: () => {},
        onRequestDelete: () => {},
        onConfirmDelete: () => {},
        onCancelDelete: () => {},
        onDismissNotice: () => {},
        onDismissConflict: () => {},
        onDismissError: () => {},
      }),
    )

    assert.match(viewHtml, /role="progressbar"/)
    assert.match(viewHtml, /Cancel Upload/)
    assert.match(viewHtml, /45%/)
    assert.match(viewHtml, /Cannot delete referenced media/)
    assert.match(viewHtml, /src\/content\/blog\/1984-uzb\.mdx/)
    assert.match(viewHtml, /application\/octet-stream/)
    assert.match(viewHtml, /Copy URL/)
    assert.match(viewHtml, /role="dialog"/)
    assert.match(viewHtml, /Confirm Delete/)

    // Closed picker renders nothing
    const closedPickerHtml = renderToStaticMarkup(
      React.createElement(MediaPickerModal, { isOpen: false }),
    )
    assert.equal(closedPickerHtml, '')

    // Open picker renders dialog without delete buttons and disables selection during upload
    const pickerHtml = renderToStaticMarkup(
      React.createElement(MediaPickerContent, {
        state: {
          ...baseState,
          status: 'success',
          items: [
            {
              key: 'uploads/2026/12/a.png',
              url: 'https://media.snaxlab.blog/uploads/2026/12/a.png',
              size: 2048,
              mimeType: 'image/png',
              originalName: 'a.png',
              isImage: true,
            },
          ],
          upload: {
            isUploading: true,
            percent: 60,
            loaded: 60,
            total: 100,
            fileName: 'upload.png',
            error: null,
          },
        },
        searchInput: '',
        onSearchInputChange: () => {},
        onSearchSubmit: (e) => e.preventDefault(),
        onClearSearch: () => {},
        onFileSelected: () => {},
        onCancelUpload: () => {},
        onLoadMore: () => {},
        onSelectItem: () => {},
        onClose: () => {},
      }),
    )
    assert.match(pickerHtml, /role="dialog"/)
    assert.match(pickerHtml, /aria-modal="true"/)
    assert.match(pickerHtml, /Select Media/)
    assert.match(pickerHtml, /Cancel Upload/)
    assert.doesNotMatch(pickerHtml, /Confirm Delete|Delete Media/)

    // Verify duplicate upload lock and no dangerouslySetInnerHTML
    const mediaViewSource = await readFile(
      new URL('../src/components/admin/MediaView.jsx', import.meta.url),
      'utf8',
    )
    assert.match(mediaViewSource, /uploadLockRef\.current/)
    assert.doesNotMatch(mediaViewSource, /dangerouslySetInnerHTML/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('isImageMediaItem enforces backend-supported MIME allowlist and rejects SVG', () => {
  for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']) {
    assert.equal(isImageMediaItem(mime, 'uploads/file'), true)
  }
  assert.equal(isImageMediaItem('image/svg+xml', 'uploads/icon.svg'), false)
  assert.equal(isImageMediaItem('image/svg+xml', 'uploads/spoofed.png'), false)
  assert.equal(isImageMediaItem('application/octet-stream', 'uploads/raw.bin'), false)
  assert.equal(isImageMediaItem(null, 'uploads/2026/12/photo.webp'), true)
  assert.equal(isImageMediaItem(null, 'uploads/2026/12/vector.svg'), false)
})

test('uploadMediaFile preserves indeterminate progress (percent: null), handles cancellation during close, and handles 401 on list/delete', async () => {
  const store = createStore()
  const file = new File([new Uint8Array([1, 2, 3, 4])], 'stream.png', { type: 'image/png' })

  // Indeterminate progress keeps percent null while tracking loaded bytes
  store.dispatch({ type: 'UPLOAD_START', fileName: 'stream.png', total: 0 })
  assert.equal(store.getState().upload.percent, null)

  store.dispatch({ type: 'UPLOAD_PROGRESS', percent: null, loaded: 2048, total: 0 })
  assert.equal(store.getState().upload.percent, null)
  assert.equal(store.getState().upload.loaded, 2048)

  // Verify MediaContent renders formatted bytes (2.0 KB) instead of 0% when percent is null
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-media-indet-'))
  try {
    const { MediaContent } = await importMediaComponents(tempDir)
    const html = renderToStaticMarkup(
      React.createElement(MediaContent, {
        state: store.getState(),
        searchInput: '',
        altInput: '',
        captionInput: '',
        copiedKey: null,
        isDragging: false,
        onSearchInputChange: () => {},
        onSearchSubmit: (e) => e.preventDefault(),
        onClearSearch: () => {},
        onAltInputChange: () => {},
        onCaptionInputChange: () => {},
        onFileSelected: () => {},
        onDragOver: () => {},
        onDragLeave: () => {},
        onDrop: () => {},
        onCancelUpload: () => {},
        onRefresh: () => {},
        onLoadMore: () => {},
        onCopyUrl: () => {},
        onRequestDelete: () => {},
        onConfirmDelete: () => {},
        onCancelDelete: () => {},
        onDismissNotice: () => {},
        onDismissConflict: () => {},
        onDismissError: () => {},
      }),
    )
    assert.match(html, /2\.0 KB/)
    assert.doesNotMatch(html, /0%/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }

  // Cancelled mid-upload (e.g., parent closed picker) does not dispatch UPLOAD_SUCCESS
  const store2 = createStore()
  const beforeItems = store2.getState().items.length
  const cancelledUpload = await uploadMediaFile(
    {
      uploadMedia: async () => ({
        ok: true,
        media: { key: 'uploads/2026/12/late.png', url: 'https://media.snaxlab.blog/late.png', size: 4 },
      }),
    },
    store2.dispatch,
    { file },
    { isCancelled: () => true },
  )
  assert.equal(cancelledUpload.cancelled, true)
  assert.equal(store2.getState().items.length, beforeItems)

  // 401 on loadMediaList & confirmDeleteMedia
  let listExpired = false
  await loadMediaList(
    {
      listMedia: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store2.dispatch,
    {},
    {
      onSessionExpired: () => {
        listExpired = true
      },
    },
  )
  assert.equal(listExpired, true)

  let delExpired = false
  await confirmDeleteMedia(
    {
      deleteMedia: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store2.dispatch,
    { item: { key: 'uploads/2026/12/a.png' } },
    {
      onSessionExpired: () => {
        delExpired = true
      },
    },
  )
  assert.equal(delExpired, true)

  // 500 on delete sets DELETE_ERROR
  const errDel = await confirmDeleteMedia(
    {
      deleteMedia: async () => {
        throw new AdminApiError(502, 'R2_STORAGE_ERROR', 'R2 error')
      },
    },
    store2.dispatch,
    { item: { key: 'uploads/2026/12/a.png' } },
  )
  assert.equal(errDel.ok, false)
  assert.equal(store2.getState().error, 'R2 error')
})

test('MediaPickerModal and MediaView include parent-close abort, isolated focus capture, input reset, and timer cleanup', async () => {
  const pickerSource = await readFile(
    new URL('../src/components/admin/MediaPickerModal.jsx', import.meta.url),
    'utf8',
  )
  assert.match(pickerSource, /isOpenRef\.current\s*=\s*isOpen/)
  assert.match(pickerSource, /isCancelled:\s*\(\)\s*=>\s*!mountedRef\.current\s*\|\|\s*!isOpenRef\.current/)
  assert.match(pickerSource, /if\s*\(res\.ok\s*&&\s*mountedRef\.current\s*&&\s*isOpenRef\.current\)/)
  assert.match(pickerSource, /input\.value\s*=\s*''/)

  const viewSource = await readFile(
    new URL('../src/components/admin/MediaView.jsx', import.meta.url),
    'utf8',
  )
  assert.match(viewSource, /copyTimerRef\.current/)
  assert.match(viewSource, /clearTimeout\(copyTimerRef\.current\)/)
  assert.match(viewSource, /finally\s*\{[\s\S]*fileInputRef\.current\.value\s*=\s*''/)
})
