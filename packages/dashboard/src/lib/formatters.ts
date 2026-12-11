import { APPROX_USD_TO_INR_RATE } from '../constants'

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const inrCompactFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

const inNumberFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const istDateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

const istTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

const istDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

export function tokenToApproxInr(tokenAmount: number): number {
  return tokenAmount * APPROX_USD_TO_INR_RATE
}

export function formatApproxInr(tokenAmount: number, options?: { decimals?: boolean }): string {
  const inr = tokenToApproxInr(tokenAmount)
  const formatted = options?.decimals === false
    ? inrCompactFormatter.format(inr)
    : inrFormatter.format(inr)
  return `≈ ${formatted}`
}

export function parseInrInput(raw: string | number): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : Number.NaN
  }
  const cleaned = raw.trim().replace(/₹/g, '').replace(/\bINR\b/gi, '').replace(/[,\s]/g, '')
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) {
    return Number.NaN
  }
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

export function formatInrAmount(inrAmount: number, options?: { decimals?: boolean }): string {
  if (options?.decimals === true) {
    return inrFormatter.format(inrAmount)
  }
  if (options?.decimals === false || Number.isInteger(inrAmount)) {
    return inrCompactFormatter.format(inrAmount)
  }
  return inrFormatter.format(inrAmount)
}

export function formatIndianNumber(value: number): string {
  return inNumberFormatter.format(value)
}

export function formatTokenWithApproxInr(
  tokenAmount: number,
  tokenSymbol = 'USDT',
  tokenDecimals = 2,
): string {
  return `${formatApproxInr(tokenAmount)} (${tokenAmount.toFixed(tokenDecimals)} ${tokenSymbol})`
}

export function formatDateIST(input: number | Date): string {
  const date = input instanceof Date ? input : new Date(input)
  return istDateFormatter.format(date)
}

export function formatTimeIST(input: number | Date): string {
  const date = input instanceof Date ? input : new Date(input)
  return `${istTimeFormatter.format(date)} IST`
}

export function formatDateTimeIST(input: number | Date): string {
  const date = input instanceof Date ? input : new Date(input)
  return `${istDateTimeFormatter.format(date)} IST`
}
