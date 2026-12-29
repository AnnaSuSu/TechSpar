import { afterEach, describe, expect, test } from 'bun:test'
import { OpenAPIHono } from '@hono/zod-openapi'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerStaticFrontend } from './static-frontend.ts'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })

describe('packaged frontend host', () => {
  test('serves immutable assets, SPA routes, and restrictive security headers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'techspar-web-')); roots.push(root)
    await mkdir(join(root, 'assets'))
    await Bun.write(join(root, 'index.html'), '<main>TechSpar</main>')
    await Bun.write(join(root, 'assets/app.js'), 'export {}')
    const app = new OpenAPIHono()
    app.get('/api/live', (c) => c.json({ ok: true }))
    registerStaticFrontend(app, root)

    expect(await (await app.request('/dashboard')).text()).toContain('TechSpar')
    const asset = await app.request('/assets/app.js')
    expect(asset.headers.get('content-type')).toContain('text/javascript')
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect(asset.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(await (await app.request('/api/live')).json()).toEqual({ ok: true })
    expect((await app.request('/api/missing')).status).toBe(404)
    expect((await app.request('/%2e%2e%2fsecret.txt')).status).toBe(404)
  })

  test('supports HTTP byte Range requests for media streaming', async () => {
    const root = await mkdtemp(join(tmpdir(), 'techspar-web-range-')); roots.push(root)
    await mkdir(join(root, 'assets'))
    await Bun.write(join(root, 'assets/intro.mp4'), '0123456789abcdef')
    const app = new OpenAPIHono()
    registerStaticFrontend(app, root)

    const partial = await app.request('/assets/intro.mp4', { headers: { range: 'bytes=0-3' } })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('accept-ranges')).toBe('bytes')
    expect(partial.headers.get('content-range')).toBe('bytes 0-3/16')
    expect(partial.headers.get('content-length')).toBe('4')
    expect(await partial.text()).toBe('0123')

    const openEnd = await app.request('/assets/intro.mp4', { headers: { range: 'bytes=12-' } })
    expect(openEnd.status).toBe(206)
    expect(openEnd.headers.get('content-range')).toBe('bytes 12-15/16')
    expect(await openEnd.text()).toBe('cdef')

    const invalid = await app.request('/assets/intro.mp4', { headers: { range: 'bytes=99-120' } })
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get('content-range')).toBe('bytes */16')
  })
})
