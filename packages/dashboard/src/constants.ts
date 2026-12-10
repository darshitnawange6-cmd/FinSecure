export const USDT_DECIMALS = 6;
export const USDT_DIVISOR = 10 ** USDT_DECIMALS;

// Indicative conversion factor for UI INR equivalents only; never used for on-chain calculations.
const parsedRate = Number(import.meta.env.VITE_USD_TO_INR_RATE);
export const APPROX_USD_TO_INR_RATE =
  Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 85;

export const DEFAULT_PHONE_COUNTRY_CODE = '+91';
