import { CURRENCIES, parseAmount, type CurrencyCode } from './money'

// Reads the text OCR found on a receipt photo and suggests a title and an amount. It only
// suggests: the form tags both "Suggested, check it" and never saves on its own. All amounts go
// through money.ts, so they come out as whole numbers in the group currency's smallest unit
// (kobo for naira, whole yen for yen).

export interface AmountCandidate {
  /** What the line said, for example "Total" or "Sub-total". */
  label: string
  amountMinor: number
  /** The one SplitIt would pick. Exactly one candidate is likely. */
  likely: boolean
}

export type ReceiptReading =
  /** One clear total. */
  | { kind: 'clear'; title: string | null; amountMinor: number }
  /** Several plausible amounts: the person picks. The likely one is first. */
  | { kind: 'several'; title: string | null; candidates: AmountCandidate[] }
  /** Nothing that looks like an amount. */
  | { kind: 'none'; title: string | null }

type LineKind = 'total' | 'subtotal' | 'tax' | 'paid' | 'change' | 'discount' | 'other'

interface Line {
  text: string
  kind: LineKind
  amount: number | null
  /** The amount was printed like money (see readAmount), not just a stray digit. */
  shaped: boolean
}

/** Shown at most in the picker. */
const MAX_CANDIDATES = 4

// "total" as OCR tends to read it: T0TAL, TOTA1, TOTAI, Tota|.
const TOTAL = String.raw`t[o0]t[a@4][l1i|]`

/**
 * A line that is only a "total" label, perhaps with a colon or a currency mark ("TOTAL",
 * "Grand Total:", "TOTAL NGN"), so its amount is on the next line. A column header such as
 * "Item Qty Price Total" also says total but has other words: it is not one.
 */
const BARE_TOTAL = new RegExp(
  String.raw`^[\W_]*(?:grand\s+)?(?:${TOTAL}(?:\s+due|\s+amount)?|amount\s+due|balance\s+due|to\s+pay)[\s:=.*-]*(?:\(?(?:ngn|jpy|[n₦#¥$€£])\)?)?[\s:=.*-]*$`,
  'iu',
)

/** What a line is about, from its words. The order matters: "sub-total" also contains "total". */
function kindOf(text: string): LineKind {
  const t = text.toLowerCase()
  if (/\bchange\b|\bchg\b|\bbalance returned\b/.test(t)) return 'change'
  if (/\bcash\b|\btender(ed)?\b|\bpaid\b|\bcard\b|\bpos\b|\btransfer\b/.test(t)) return 'paid'
  if (new RegExp(String.raw`\bsub[\s\-_.]*${TOTAL}`).test(t)) return 'subtotal'
  if (/\bvat\b|\btax\b|\bservice charge\b/.test(t)) return 'tax'
  if (/\bdiscount\b|\bsavings?\b|\bpromo\b/.test(t)) return 'discount'
  if (
    new RegExp(
      String.raw`\b(grand\s+)?${TOTAL}\b|\bamount\s+due\b|\bbalance\s+due\b|\bto\s+pay\b`,
    ).test(t)
  ) {
    return 'total'
  }
  return 'other'
}

/**
 * Fixes letters OCR commonly reads for digits, but only right next to a digit or a digit
 * separator, so words are left alone: "17,63O.OO" -> "17,630.00", "Rice" stays "Rice".
 */
function fixDigitLookalikes(text: string): string {
  const map: Record<string, string> = {
    O: '0',
    o: '0',
    D: '0',
    Q: '0',
    l: '1',
    I: '1',
    '|': '1',
    S: '5',
    B: '8',
  }
  let out = text
  // Repeat, so "OO" after a digit becomes "00" one letter at a time.
  for (let i = 0; i < 6; i++) {
    const next = out.replace(
      /(?<=[0-9][,.]?)[OoDQlI|SB]|[OoDQlI|SB](?=[,.]?[0-9])/g,
      (ch) => map[ch] ?? ch,
    )
    if (next === out) break
    out = next
  }
  return out
}

/**
 * The last amount on a line (receipts put prices on the right), in minor units, or null.
 * Handles NGN / N / ₦ / # (how OCR often reads ₦) and ¥ / JPY prefixes, thousands separators
 * (commas, or spaces OCR inserts), a decimal comma, and a trailing ".00" on yen.
 */
export function lastAmount(text: string, currency: CurrencyCode): number | null {
  return readAmount(text, currency)?.minor ?? null
}

/** Stands in for a currency mark that was just before a number. */
const MARK = '\u0001'

/**
 * The last amount on a line, and whether it was printed like money: with a thousands separator or
 * decimals, after a currency mark, or with at least three digits. A lone "7" read from a smudge
 * is not money-shaped; lines without a "total" keyword only count money-shaped amounts.
 */
function readAmount(
  text: string,
  currency: CurrencyCode,
): { minor: number; moneyShaped: boolean } | null {
  const { exponent } = CURRENCIES[currency]
  let s = fixDigitLookalikes(text)
  // Currency marks just before a number: NGN, N, ₦ and # (OCR's usual reading of ₦); ¥ and JPY.
  s = s.replace(/(?:NGN|JPY|[N₦#¥])\s?(?=\d)/gu, MARK)
  // "17 630.00" -> "17,630.00": a space OCR put where the thousands comma was.
  s = s.replace(/(\d) (\d{3})(?=[.,]\d{2}\b)/g, '$1,$2')
  // Number-like runs that are not part of a word, a date, a time, a percentage or a quantity.
  const matches = [...s.matchAll(/(?<![\w/:.,-])(\d[\d,.]*\d|\d)(?![\w%/:]|[.,]\d)/g)]
  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]
    const token = match?.[1] ?? ''
    const minor = tokenToMinor(token, exponent)
    if (minor !== null) {
      const parsed = parseAmount(minor.text, currency)
      if (parsed.ok) {
        const marked = s[(match?.index ?? 0) - 1] === MARK
        const moneyShaped = marked || /[.,]/.test(token) || token.length >= 3
        return { minor: parsed.minor, moneyShaped }
      }
    }
  }
  return null
}

/** One number token as text parseAmount accepts ("17630.00"), or null if it can't be money. */
function tokenToMinor(token: string, exponent: 0 | 2): { text: string } | null {
  let t = token
  // European style "17.630,00": dots group thousands, the comma is the decimal point.
  if (/^\d{1,3}(\.\d{3})+,\d{2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.')
  // "17630,00": a decimal comma.
  else if (/^\d+,\d{2}$/.test(t)) t = t.replace(',', '.')
  // Yen has no decimals, but a till may still print "2,728.00".
  if (exponent === 0) t = t.replace(/[.,]00$/, '')
  // Commas must group thousands properly; anything else is not an amount.
  if (t.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return null
  if ((t.match(/\./g) ?? []).length > 1) return null
  const decimals = t.includes('.') ? (t.split('.')[1] ?? '').length : 0
  if (decimals > exponent) return null
  return { text: t.replace(/,/g, '') }
}

/** A receipt line is never this long; capping it keeps every pattern here quick. */
const MAX_LINE = 200

/** OCR text as tidy, non-empty lines of at most MAX_LINE characters. */
function ocrLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.slice(0, MAX_LINE).replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
}

/** The receipt's lines, each with what it is about and its amount. */
function readLines(text: string, currency: CurrencyCode): Line[] {
  const raw = ocrLines(text)
  const lines: Line[] = raw.map((l) => {
    const read = readAmount(l, currency)
    return {
      text: l,
      kind: kindOf(l),
      amount: read?.minor ?? null,
      shaped: read?.moneyShaped ?? false,
    }
  })
  // "TOTAL" alone on its line, with the amount on the next one. Not a column header that ends in
  // "Total": the line after that is the first item, and its price is not a total.
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (
      line.kind === 'total' &&
      line.amount === null &&
      BARE_TOTAL.test(line.text) &&
      next?.kind === 'other' &&
      next.amount !== null
    ) {
      line.amount = next.amount
      line.shaped = next.shaped
      next.amount = null
    }
  })
  return lines
}

const SKIP_TITLE =
  /receipt|invoice|welcome|tel\b|phone|www|http|@|date|time|cashier|till|vat|tax|total|thank|customer|copy|order|table/i

/** A printed rule ("-----", "*****"), not text: the title is looked for below it. */
const RULE_LINE = /^[\s*=_~.-]+$/
/** Decoration around a name: "*** SHOPRITE ***". */
const DECORATION = /^[\s*=_~.-]+|[\s*=_~.-]+$/g
/** Everything a shop name is made of. Any other symbol (], |, ¢, §…) means OCR garbled the line. */
const NAME_CHARS = /^[\p{L}\p{N} &'’.,:/()!-]+$/u

/**
 * A short word in capitals with a repeated letter ("HAA", "III", "WW") in front of the name:
 * the usual reading of a logo printed beside it.
 */
function looksLikeLogo(word: string): boolean {
  return /^\p{Lu}{2,3}$/u.test(word) && new Set(word).size < word.length
}

/**
 * A shop name to suggest as the title, from the first line at the top that isn't a heading, a
 * date, a phone number or a printed rule. "SHOPRITE LEKKI" -> "Shoprite Lekki".
 * If that line is garbled (mostly symbols or digits, a stray symbol, a logo read as a word),
 * there is no title: an empty box is better than junk to delete. Suggestion only.
 */
export function suggestTitle(text: string): string | null {
  for (const line of ocrLines(text).slice(0, 6)) {
    if (SKIP_TITLE.test(line) || RULE_LINE.test(line)) continue
    return titleFrom(line.replace(DECORATION, ''))
  }
  return null
}

/** The line as a title, or null when it is garbled. */
function titleFrom(line: string): string | null {
  const letters = (line.match(/\p{L}/gu) ?? []).length
  const visible = line.replace(/\s/g, '').length
  if (letters < 3 || letters / visible < 0.75) return null
  if (!NAME_CHARS.test(line)) return null
  const words = line.split(' ')
  if (words.length > 1 && looksLikeLogo(words[0] ?? '')) return null
  return words.map(fixTitleWord).join(' ').slice(0, 60)
}

/**
 * One word of a shop name, tidied. In a word printed in capitals (most letters upper case), OCR's
 * usual slips are undone: 0 between letters is O, and 1 or a lowercase l is I. Shouted words
 * become Title Case: "SH0PRITE" -> "Shoprite", "LEKKl" -> "Lekki". Other words are left as read.
 */
function fixTitleWord(word: string): string {
  const letters = word.match(/\p{L}/gu) ?? []
  const upper = letters.filter((ch) => ch === ch.toUpperCase() && ch !== ch.toLowerCase()).length
  if (letters.length < 2 || upper / letters.length < 0.6) return word
  const fixed = word
    .replace(/(?<=\p{L})0|0(?=\p{L})/gu, 'O')
    .replace(/(?<=\p{L})[1l]|[1l](?=\p{L})/gu, 'I')
  return fixed.charAt(0).toUpperCase() + fixed.slice(1).toLowerCase()
}

/**
 * When OCR lost the word "total", the receipt's own arithmetic can still point at it:
 * - cash handed over minus the change is the total (and the cash amount is not a candidate);
 * - the sub-total plus the tax is the total.
 * The total must itself appear on the receipt. Null when neither check finds one.
 */
function totalFromArithmetic(
  lines: readonly (Line & { amount: number })[],
  pool: readonly (Line & { amount: number })[],
): { total: number; tendered: Set<number> } | null {
  const present = new Set(pool.map((l) => l.amount))
  const changes = lines.filter((l) => l.kind === 'change').map((l) => l.amount)
  for (const change of changes) {
    for (const given of [...present].sort((a, b) => b - a)) {
      if (given > change && present.has(given - change)) {
        return { total: given - change, tendered: new Set([given]) }
      }
    }
  }
  const subtotals = lines.filter((l) => l.kind === 'subtotal').map((l) => l.amount)
  const taxes = lines.filter((l) => l.kind === 'tax').map((l) => l.amount)
  for (const sub of subtotals) {
    for (const tax of taxes) {
      if (present.has(sub + tax)) return { total: sub + tax, tendered: new Set() }
    }
  }
  return null
}

/** A tidy label for the picker, from the line without its amount. */
function labelOf(line: Line): string {
  const words = line.text
    // Only the last number on the line: "Green tea x4 760" keeps its "x4".
    .replace(/\s*(?:NGN|JPY|[N₦#¥])?\s?[\dOoDQlI|SB][\d,.OoDQlI|SB]*$/u, '')
    .replace(/[:=*.-]+$/, '')
    .trim()
  if (line.kind === 'total') return 'Total'
  if (line.kind === 'subtotal') return 'Sub-total'
  if (!words) return 'Amount'
  return words.length > 30 ? `${words.slice(0, 29)}…` : words
}

/**
 * Reads OCR text from a receipt:
 * - a line saying "total" (not "sub-total") wins; with one such amount it is clear;
 * - cash, card, tendered and change are never the total, nor tax or discount lines;
 * - several plausible amounts give a short list, the most likely first;
 * - nothing plausible gives "none".
 */
export function readReceiptText(text: string, currency: CurrencyCode): ReceiptReading {
  const title = suggestTitle(text)
  const lines = readLines(text, currency)
  const withAmount = lines.filter(
    (l): l is Line & { amount: number } => l.amount !== null && l.amount > 0,
  )

  const totals = withAmount.filter((l) => l.kind === 'total')
  const distinctTotals = [...new Set(totals.map((l) => l.amount))]
  if (distinctTotals.length === 1 && distinctTotals[0] !== undefined) {
    return { kind: 'clear', title, amountMinor: distinctTotals[0] }
  }

  let pool: (Line & { amount: number })[]
  let likelyAmount: number
  /** The total found by arithmetic, when that is how it was found. */
  let byArithmeticTotal: number | null = null
  if (distinctTotals.length > 1) {
    // Several different "total" lines (before and after a discount, say): the last printed is
    // usually what was paid. Sub-totals go in the list too, never marked likely.
    pool = [...totals, ...withAmount.filter((l) => l.kind === 'subtotal')]
    likelyAmount = totals.at(-1)?.amount ?? 0
  } else {
    // No readable "total" line: every amount except payments, change, tax and discounts.
    // Without a total line there is no sign this is a receipt, so stray digits don't count.
    pool = withAmount.filter((l) => (l.kind === 'other' || l.kind === 'subtotal') && l.shaped)
    const byArithmetic = totalFromArithmetic(withAmount, pool)
    if (byArithmetic) {
      pool = pool.filter((l) => !byArithmetic.tendered.has(l.amount))
      likelyAmount = byArithmetic.total
      byArithmeticTotal = byArithmetic.total
    } else {
      // Otherwise the largest: the total is at least as big as any one line on the receipt.
      likelyAmount = Math.max(0, ...pool.map((l) => l.amount))
    }
  }
  // Nothing to suggest: a 'shop name' read from such a photo is noise too.
  if (pool.length === 0) return { kind: 'none', title: null }

  const seen = new Set<number>()
  const candidates: AmountCandidate[] = []
  const ordered = [
    ...pool.filter((l) => l.amount === likelyAmount),
    ...pool.filter((l) => l.amount !== likelyAmount).sort((a, b) => b.amount - a.amount),
  ]
  for (const line of ordered) {
    if (seen.has(line.amount)) continue
    seen.add(line.amount)
    candidates.push({
      // Worked out from the receipt's arithmetic: it is the total, whatever OCR made of its label.
      label: byArithmeticTotal === line.amount ? 'Total' : labelOf(line),
      amountMinor: line.amount,
      likely: candidates.length === 0,
    })
    if (candidates.length === MAX_CANDIDATES) break
  }
  const [only] = candidates
  if (candidates.length === 1 && only)
    return { kind: 'clear', title, amountMinor: only.amountMinor }
  return { kind: 'several', title, candidates }
}
