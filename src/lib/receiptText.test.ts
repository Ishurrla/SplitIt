import { describe, expect, it } from 'vitest'
import { lastAmount, readReceiptText, suggestTitle } from './receiptText'

// Text as Tesseract tends to return it: mostly right, with letters for digits, stray symbols,
// broken spacing and the naira sign read as N or #. Amounts must come out as whole minor units.

const CLEAN_NGN = `SHOPRITE LEKKI
28 Nov · Till 3
Rice 10kg 9,800.00
Chicken 2kg 5,400.00
Pure water x6 1,200.00
Sub-total 16,400.00
VAT 7.5% 1,230.00
TOTAL 17,630.00
Cash 20,000.00
Change 2,370.00
THANK YOU`

// The same receipt read badly: O for 0, 1 as l, a T0TAL, the naira sign as N and #, spaces in
// numbers, a ghost line and a smudged change line.
const MESSY_NGN = `SH0PRITE LEKKl
28 Nov . Til1 3
Rice lOkg   9,8OO.OO
Chicken 2kg  5,4OO.00
Pure water x6 1,2OO.OO
- - - - - - - - - - - -
Sub-tota1    16,4O0.0O
VAT 7.5%     1,23O.OO
T0TAL      N17 630.00
Cash       #20,0OO.00
Chanqe      2,37O.OO
:. THANK Y0U ,`

const CLEAN_JPY = `LAWSON SHIBUYA
28 Nov · Till 3
Onigiri set 1,080
Green tea x4 760
Umbrella 640
Sub-total 2,480
Tax 10% 248
TOTAL ¥2,728
Cash 3,000
Change 272`

describe('lastAmount', () => {
  it('reads naira into kobo, whatever the prefix', () => {
    expect(lastAmount('TOTAL 17,630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL N17,630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL ₦17,630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL NGN 17,630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL #17,630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL 17630', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL 17,630.5', 'NGN')).toBe(1_763_050)
  })

  it('fixes letters read for digits, but only inside numbers', () => {
    expect(lastAmount('T0TAL N17,63O.OO', 'NGN')).toBe(1_763_000)
    expect(lastAmount('Rice lOkg 9,8OO.OO', 'NGN')).toBe(980_000)
    expect(lastAmount('Total 1S,000.00', 'NGN')).toBe(1_500_000)
  })

  it('takes spaces and decimal commas the way OCR and some tills print them', () => {
    expect(lastAmount('TOTAL 17 630.00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL 17630,00', 'NGN')).toBe(1_763_000)
    expect(lastAmount('TOTAL 17.630,00', 'NGN')).toBe(1_763_000)
  })

  it('yen has no decimals: a trailing .00 is dropped, real decimals are not money', () => {
    expect(lastAmount('TOTAL ¥2,728', 'JPY')).toBe(2_728)
    expect(lastAmount('TOTAL 2,728.00', 'JPY')).toBe(2_728)
    expect(lastAmount('TOTAL JPY 2728', 'JPY')).toBe(2_728)
    expect(lastAmount('Weight 2.75', 'JPY')).toBeNull()
  })

  it('ignores quantities, percentages, dates, times and words', () => {
    expect(lastAmount('Chicken 2kg', 'NGN')).toBeNull()
    expect(lastAmount('Pure water x6', 'NGN')).toBeNull()
    expect(lastAmount('VAT 7.5%', 'NGN')).toBeNull()
    expect(lastAmount('Date 28/11/2026 10:45', 'NGN')).toBeNull()
    expect(lastAmount('THANK YOU', 'NGN')).toBeNull()
  })

  it('refuses badly grouped numbers rather than guess', () => {
    expect(lastAmount('TOTAL 17,63,0.00', 'NGN')).toBeNull()
    expect(lastAmount('TOTAL 1.2.3', 'NGN')).toBeNull()
  })
})

describe('readReceiptText', () => {
  it('a clean naira receipt: the TOTAL line, not sub-total, cash or change', () => {
    expect(readReceiptText(CLEAN_NGN, 'NGN')).toEqual({
      kind: 'clear',
      title: 'Shoprite Lekki',
      amountMinor: 1_763_000,
    })
  })

  it('a messy naira receipt still gives ₦17,630.00', () => {
    const r = readReceiptText(MESSY_NGN, 'NGN')
    expect(r).toMatchObject({ kind: 'clear', amountMinor: 1_763_000 })
    // OCR read SH0PRITE and LEKKl: capitalised words get 0 -> O and l -> I back.
    expect(r.title).toBe('Shoprite Lekki')
  })

  it('a yen receipt: whole yen, tax and change ignored', () => {
    expect(readReceiptText(CLEAN_JPY, 'JPY')).toEqual({
      kind: 'clear',
      title: 'Lawson Shibuya',
      amountMinor: 2_728,
    })
  })

  it('finds the total on the line after the word TOTAL', () => {
    const text = `MAMA CASS KITCHEN\nJollof rice 3,500.00\nChicken 2,000.00\nTOTAL\n5,500.00\nPOS 5,500.00`
    expect(readReceiptText(text, 'NGN')).toMatchObject({ kind: 'clear', amountMinor: 550_000 })
  })

  it('a column header ending in "Total" does not make the first item a total', () => {
    // Made-up receipt with a table: the header says "Total" with no amount, and the next line is
    // the first item. Its price (7.00) used to be read as a second total, giving a picker.
    const text = `CORNER BOOKS
Item Qty Price Total
Notebook 2 $3.50 $7.00
Pens 1 $2.25 $2.25
Sub Total: $9.25
Tax: $0.75
Total: $10.00`
    expect(readReceiptText(text, 'USD')).toEqual({
      kind: 'clear',
      title: 'Corner Books',
      amountMinor: 1_000,
    })
  })

  it('a bare total label still takes the amount on the next line', () => {
    for (const label of [
      'TOTAL',
      'Total:',
      'GRAND TOTAL',
      'TOTAL NGN',
      '** TOTAL **',
      'Amount due',
    ]) {
      const text = `Rice 3,500.00\nBeans 2,000.00\n${label}\n5,500.00`
      expect(readReceiptText(text, 'NGN'), label).toMatchObject({
        kind: 'clear',
        amountMinor: 550_000,
      })
    }
  })

  it('also knows "grand total", "amount due" and "balance due"', () => {
    expect(readReceiptText('Items 900.00\nGrand Total 1,000.00', 'NGN')).toMatchObject({
      amountMinor: 100_000,
    })
    expect(readReceiptText('Items 900.00\nAmount due 1,000.00', 'NGN')).toMatchObject({
      amountMinor: 100_000,
    })
    expect(readReceiptText('Items 900.00\nBalance due: 1,000.00', 'NGN')).toMatchObject({
      amountMinor: 100_000,
    })
  })

  it('never takes cash tendered or change as the total', () => {
    const text = 'Bread 1,200.00\nCash tendered 5,000.00\nChange 3,800.00'
    expect(readReceiptText(text, 'NGN')).toMatchObject({ kind: 'clear', amountMinor: 120_000 })
  })

  it('several different totals: the picker, the last printed one marked most likely', () => {
    const text = `ITEMS 20,000.00\nTOTAL 20,000.00\nDiscount 2,000.00\nTOTAL DUE 18,000.00\nSub-total 20,000.00`
    expect(readReceiptText(text, 'NGN')).toEqual({
      kind: 'several',
      title: null,
      candidates: [
        { label: 'Total', amountMinor: 1_800_000, likely: true },
        { label: 'Total', amountMinor: 2_000_000, likely: false },
      ],
    })
  })

  it('no "total" anywhere: the largest amount is most likely, others listed after it', () => {
    const text = `CORNER SHOP\nBread 1,200.00\nEggs 2,400.00\nMilk 1,800.00\nCash 10,000.00`
    const r = readReceiptText(text, 'NGN')
    expect(r.kind).toBe('several')
    if (r.kind !== 'several') return
    expect(r.candidates[0]).toEqual({ label: 'Eggs', amountMinor: 240_000, likely: true })
    expect(r.candidates.map((c) => c.amountMinor)).toEqual([240_000, 180_000, 120_000])
    expect(r.candidates.some((c) => c.amountMinor === 1_000_000)).toBe(false)
  })

  it("OCR lost TOTAL and Cash: the receipt's arithmetic still finds the total", () => {
    // What Tesseract actually read from scripts/fixtures/ocr/jpy-phone.jpg (docs/ocr-fixtures.md):
    // TOTAL came out as "Joa." and Cash as "erin".
    const read = `LAWSON SHIBUYA

28 Nov - 7i}] 3
Sais wet 1,080
Green tea x4 760
Umbrella 640
Sub-total 2,480
Tax 10% 248
Joa. 2,728
erin 3,000
Change 272

THANK You`
    const r = readReceiptText(read, 'JPY')
    expect(r.kind).toBe('several')
    if (r.kind !== 'several') return
    // 3,000 - 272 = 2,728: the total, marked most likely; 3,000 was the cash, so it is dropped.
    // Labelled "Total" (OCR's "Joa." says nothing), and "Green tea x4" keeps its "x4".
    expect(r.candidates[0]).toEqual({ label: 'Total', amountMinor: 2_728, likely: true })
    expect(r.candidates.some((c) => c.amountMinor === 3_000)).toBe(false)
    expect(r.candidates.map((c) => c.label)).toContain('Green tea x4')
  })

  it('without change, sub-total plus tax points at the total', () => {
    // "T0TA": OCR dropped the L, so no line says total.
    const text = `Rice 9,000.00
Sub-total 16,400.00
VAT 1,230.00
T0TA 17,630.00`
    const r = readReceiptText(text, 'NGN')
    expect(r.kind).toBe('several')
    if (r.kind !== 'several') return
    expect(r.candidates[0]).toMatchObject({ amountMinor: 1_763_000, likely: true })
  })

  it('a photo with no text: OCR noise is not a list of amounts', () => {
    // What Tesseract read from scripts/fixtures/ocr/no-text.jpg (coloured circles, no words) in
    // the browser, which first offered ¥7, ¥5 and ¥4 as totals (decision log 38).
    const read = `7 Ny Bb
5
Pr @ | 4 Pp`
    expect(readReceiptText(read, 'JPY')).toEqual({ kind: 'none', title: null })
    expect(readReceiptText(read, 'NGN')).toEqual({ kind: 'none', title: null })
  })

  it('still lists small prices that are printed like money', () => {
    const r = readReceiptText(['Gum 50.00', 'Water 150.00'].join('\n'), 'NGN')
    expect(r.kind).toBe('several')
    const yen = readReceiptText(['Gum ¥80', 'Tea 120'].join('\n'), 'JPY')
    expect(yen.kind).toBe('several')
  })

  it('nothing that looks like money: none', () => {
    expect(readReceiptText('', 'NGN')).toEqual({ kind: 'none', title: null })
    expect(readReceiptText('~~ ;; . ,\n|||', 'NGN')).toEqual({ kind: 'none', title: null })
    expect(readReceiptText('THANK YOU\nVAT 7.5%\nChange 200.00', 'NGN')).toMatchObject({
      kind: 'none',
    })
  })
})

describe('suggestTitle', () => {
  it('takes the first line that looks like a name, not dates, phone numbers or headings', () => {
    expect(suggestTitle('RECEIPT\nTel 0803 000 0000\nCHICKEN REPUBLIC\nIkeja')).toBe(
      'Chicken Republic',
    )
    expect(suggestTitle('Mama Cass Kitchen\n28/11')).toBe('Mama Cass Kitchen')
    expect(suggestTitle('28/11/2026 10:45\n12345')).toBeNull()
  })

  it('looks past printed rules and decoration around the name', () => {
    expect(suggestTitle('------------\nSUNRISE DELI\n12 Marina Road')).toBe('Sunrise Deli')
    expect(suggestTitle('*** SUNRISE DELI ***')).toBe('Sunrise Deli')
    expect(suggestTitle("Ben & Jerry's\nIkeja")).toBe("Ben & Jerry's")
  })

  it('a garbled first line gives no title rather than junk', () => {
    // Made-up OCR slips: a stray bracket, a line that is mostly symbols, a logo read as "XXO".
    expect(suggestTitle('Lakeview Cafe]\nHarbour Street')).toBeNull()
    expect(suggestTitle('|{ ~¢ ;; Rk\nLAKEVIEW CAFE')).toBeNull()
    expect(suggestTitle('XXO LAKEVIEW CAFE\n4 Harbour Street')).toBeNull()
    // A short shouted name on its own is still a title.
    expect(suggestTitle('ZOO\nHarbour Street')).toBe('Zoo')
  })
})
