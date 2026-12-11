export interface NativeSmsMessage {
  id?: string;
  address: string;
  body: string;
  timestamp: number;
}

export interface SmsPermissionState {
  available: boolean;
  readGranted: boolean;
  message: string;
}

const OTP_PATTERN = /\b(?:otp|one[-\s]?time password|verification code|security code|passcode)\b/i;
const PROMOTION_PATTERN = /\b(?:offer|promotion|promo|discount|coupon|cashback|cash\s*back|rewards?(?:\s+points?)?|lucky draw|sale|bogo|refer and earn|win a prize|shop now|buy now|apply now|claim now|use code|click here)\b/i;
const MONEY_AMOUNT_PATTERN = /(?:₹\s*[\d,]+(?:\.\d{1,2})?|\b(?:inr|rs\.?)\s*[\d,]+(?:\.\d{1,2})?|\b[\d,]+(?:\.\d{1,2})?\s*(?:inr|rs\.?))/i;
const TRANSACTION_ACTION_PATTERN = /\b(?:debit(?:ed)?|credit(?:ed)?|spent|paid|pay(?:ment)?s?|received|sent|transferred|withdrawn|charged|purchased?|used|transaction|txn|settled|processed|approved|refunded?)\b/i;
const PAYMENT_RAIL_PATTERN = /\b(?:upi|imps|neft|rtgs|cards?|pos|atm)\b/i;
const COMPLETED_ACTIVITY_PATTERN = /\b(?:debited|credited|spent|paid|received|sent|transferred|withdrawn|charged|purchased|used|refunded|payment\s+(?:successful|completed)|transaction\s+(?:successful|completed)|purchase\s+(?:approved|successful))\b/i;

export function isBankTransactionSms(body: string): boolean {
  if (OTP_PATTERN.test(body) || !MONEY_AMOUNT_PATTERN.test(body)) return false;

  const hasTransactionSignal =
    TRANSACTION_ACTION_PATTERN.test(body) || PAYMENT_RAIL_PATTERN.test(body);
  if (!hasTransactionSignal) return false;

  return !PROMOTION_PATTERN.test(body) || COMPLETED_ACTIVITY_PATTERN.test(body);
}

export function getSmsDeduplicationKeys(message: NativeSmsMessage): string[] {
  const keys: string[] = [];
  if (message.id) keys.push(`sms-id:${message.id}`);

  const body = message.body.trim().replace(/\s+/g, ' ').toLowerCase();
  const address = message.address.trim().toLowerCase();
  if (Number.isFinite(message.timestamp) && message.timestamp > 0 && body) {
    keys.push(`sms-time:${message.timestamp}:${hash(`${address}|${body}`)}`);
  } else if (body) {
    keys.push(`sms-body:${hash(`${address}|${body}`)}`);
  }
  return keys;
}

export function getPrimarySmsDeduplicationKey(message: NativeSmsMessage): string {
  const keys = getSmsDeduplicationKeys(message);
  return keys.find((key) => key.startsWith('sms-time:')) ?? keys[0] ?? '';
}

function hash(value: string): string {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  }
  return (result >>> 0).toString(36);
}
