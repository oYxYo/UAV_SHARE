import { afterEach, describe, expect, it } from 'vitest'
import { rewriteVideoStreamUrl } from '../video/videoStreamUrl'

describe('rewriteVideoStreamUrl', () => {
  const originalLocation = window.location

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    })
  })

  it('rewrites localhost WHEP host to current page host', () => {
    Object.defineProperty(window, 'location', {
      value: { hostname: '192.168.1.100', protocol: 'http:' },
      writable: true,
      configurable: true,
    })

    expect(rewriteVideoStreamUrl('http://localhost:8889/uav_UA-6F04-2407-000001-W/whep')).toBe(
      'http://192.168.1.100:8889/uav_UA-6F04-2407-000001-W/whep',
    )
  })

  it('rewrites 127.0.0.1 WHEP host to current page host', () => {
    Object.defineProperty(window, 'location', {
      value: { hostname: '10.0.0.5', protocol: 'http:' },
      writable: true,
      configurable: true,
    })

    expect(rewriteVideoStreamUrl('http://127.0.0.1:8889/uav_x/whep')).toBe(
      'http://10.0.0.5:8889/uav_x/whep',
    )
  })

  it('rewrites leftover localhost ws host to current page host', () => {
    Object.defineProperty(window, 'location', {
      value: { hostname: '192.168.1.100', protocol: 'http:' },
      writable: true,
      configurable: true,
    })

    expect(rewriteVideoStreamUrl('ws://localhost:9002/video/10.6.209.8%3A8071')).toBe(
      'ws://192.168.1.100:9002/video/10.6.209.8%3A8071',
    )
  })

  it('leaves non-local hosts unchanged', () => {
    Object.defineProperty(window, 'location', {
      value: { hostname: '192.168.1.100', protocol: 'http:' },
      writable: true,
      configurable: true,
    })

    const url = 'http://10.6.209.8:8889/uav_x/whep'
    expect(rewriteVideoStreamUrl(url)).toBe(url)
  })

  it('leaves non-http play urls unchanged', () => {
    Object.defineProperty(window, 'location', {
      value: { hostname: '192.168.1.100', protocol: 'http:' },
      writable: true,
      configurable: true,
    })

    const url = 'rtsp://localhost:8554/video'
    expect(rewriteVideoStreamUrl(url)).toBe(url)
  })
})
