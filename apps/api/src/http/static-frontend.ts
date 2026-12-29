import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { OpenAPIHono } from '@hono/zod-openapi'

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' https: wss:; worker-src 'self' blob:",
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
}

function safeFile(root: string, requestPath: string): string | undefined {
  let decoded: string
  try { decoded = decodeURIComponent(requestPath) } catch { return undefined }
  if (decoded.includes('\\') || decoded.split('/').some((part) => part === '..')) return undefined
  const base = resolve(root)
  const path = resolve(base, `.${decoded}`)
  return path === base || path.startsWith(`${base}${sep}`) ? path : undefined
}

async function regularFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile() } catch { return false }
}

function parseByteRange(header: string, total: number): { start: number; end: number } | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return 'invalid'
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) {
    return 'invalid'
  }
  return { start, end }
}

export function registerStaticFrontend(app: OpenAPIHono, webDir: string): void {
  const index = resolve(webDir, 'index.html')
  app.get('*', async (c) => {
    const path = c.req.path
    if (path === '/openapi.json' || path.startsWith('/api/') || path.startsWith('/ws/')) return c.notFound()
    const candidate = safeFile(webDir, path)
    if (!candidate) return c.notFound()
    const file = await regularFile(candidate) ? candidate : extname(path) ? undefined : index
    if (!file || !await regularFile(file)) return c.notFound()
    const bytes = new Uint8Array(await readFile(file))
    const headers = new Headers(SECURITY_HEADERS)
    headers.set('Content-Type', MIME_TYPES[extname(file).toLowerCase()] || 'application/octet-stream')
    headers.set('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    headers.set('Accept-Ranges', 'bytes')

    const rangeHeader = c.req.header('range')
    if (rangeHeader && bytes.byteLength > 0) {
      const range = parseByteRange(rangeHeader, bytes.byteLength)
      if (range === 'invalid') {
        headers.set('Content-Range', `bytes */${bytes.byteLength}`)
        return new Response(null, { status: 416, headers })
      }
      const slice = bytes.subarray(range.start, range.end + 1)
      headers.set('Content-Range', `bytes ${range.start}-${range.end}/${bytes.byteLength}`)
      headers.set('Content-Length', String(slice.byteLength))
      return new Response(slice, { status: 206, headers })
    }

    headers.set('Content-Length', String(bytes.byteLength))
    return new Response(bytes, { status: 200, headers })
  })
}
