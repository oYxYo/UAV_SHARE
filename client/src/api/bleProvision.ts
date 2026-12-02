import { apiFetch, apiUrl, readJson } from './http'

export type BleDevice = {
  address: string
  name: string
  rssi: number | null
  lastSeenAt?: string
}

export type BleStatus = {
  enabled: boolean
  running: boolean
  ready: boolean
  lastError: string | null
  devices: BleDevice[]
  defaultSsid?: string | null
  hasDefaultPassword?: boolean
}

export type BleWifiSuggest = {
  hostSsid: string | null
  defaultSsid: string | null
  hasDefaultPassword: boolean
}

export type BleProvisionCredentials = {
  ssid: string
  /** Omit to fall back to server `.env` password; pass "" for open network. */
  password?: string
}

type ApiEnvelope<T> = {
  ok?: boolean
  data?: T
  error?: string
}

async function requestBle<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(apiUrl(path), init)
  const body = await readJson<ApiEnvelope<T>>(response)
  if (!response.ok || !body.ok || body.data == null) {
    throw new Error(body.error || 'ble_operation_failed')
  }
  return body.data
}

export const getBleStatus = () => requestBle<BleStatus>('/uav/ble/status')

export const getBleWifiSuggest = () => requestBle<BleWifiSuggest>('/uav/ble/wifi-suggest')

export const scanBleDevices = () =>
  requestBle<{ devices: BleDevice[] }>('/uav/ble/scan', { method: 'POST' })

export const provisionBleDevice = (address: string, credentials?: BleProvisionCredentials) => {
  const body: Record<string, string> = { address }
  if (credentials?.ssid != null) body.ssid = credentials.ssid
  if (credentials && Object.prototype.hasOwnProperty.call(credentials, 'password')) {
    body.password = credentials.password ?? ''
  }
  return requestBle<{
    address?: string
    ip?: string
    wsPort?: number
    uavId?: string
    serialNumber?: string
  }>('/uav/ble/provision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
