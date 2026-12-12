import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Phase 03 guardrails:
 * - PR / approved PO are commitments, not FI liabilities.
 * - Goods receipt posts through the centralized MM→FICO accounting bridge.
 * - GR reversal refuses blind reversal once invoiced/matched/returned.
 */
describe('AP Phase 03 — MM procure-to-pay financial boundaries', () => {
    const root = join(__dirname, '..')

    it.each([
        'mm/purchase-requisition/purchase-requisition.service.ts',
        'mm/purchase-order/purchase-order.service.ts',
    ])('%s contains no automatic journal call', (relativePath) => {
        const source = readFileSync(join(root, relativePath), 'utf8')
        expect(source).not.toMatch(
            /postAutomaticJournal|createFromAccountingEvent|ficoJournalEntry\.create/,
        )
    })

    it('purchase order service retains commercial / logistics dimensions', () => {
        const source = readFileSync(
            join(root, 'mm/purchase-order/purchase-order.service.ts'),
            'utf8',
        )
        for (const token of [
            'supplierId',
            'companyId',
            'branchId',
            'currencyId',
            'paymentTermsId',
            'warehouseId',
            'costCenterId',
        ]) {
            expect(source).toContain(token)
        }
    })

    it('goods receipt posts accounting via inventory/domain events, not a parallel journal writer', () => {
        const source = readFileSync(
            join(root, 'mm/stock-ops/goods-receipt.service.ts'),
            'utf8',
        )
        expect(source).not.toMatch(/ficoJournalEntry\.create|postAutomaticJournal/)
        expect(source).toMatch(/goodsReceiptPosted|GOODS_RECEIPT/)
    })

    it('goods receipt reversal blocks invoiced / matched / returned receipts', () => {
        const source = readFileSync(
            join(root, 'mm/stock-ops/goods-receipt.service.ts'),
            'utf8',
        )
        expect(source).toContain('ficoGrIrOpenItem.findMany')
        expect(source).toContain(
            'Use the corrective invoice/match workflow instead of reversing the receipt',
        )
    })

    it('AP invoice posting fails closed when GR/IR open items are missing', () => {
        const source = readFileSync(
            join(root, 'fico/fico-accounts-payable.service.ts'),
            'utf8',
        )
        expect(source).toContain('applyInvoiceAllocations')
        expect(source).toContain('Cannot post invoice: GR/IR open item missing')
    })

    it('MM accounting events resolve inventory and GR/IR through centralized determination', () => {
        const determination = readFileSync(
            join(root, 'fico/fico-account-determination.service.ts'),
            'utf8',
        )
        expect(determination).toContain('resolveMmPosting')
        expect(determination).toContain("'GR_IR'")
        const journal = readFileSync(join(root, 'fico/fico-journal.service.ts'), 'utf8')
        expect(journal).toMatch(/createFromAccountingEvent|postAutomaticJournal/)
    })
})
