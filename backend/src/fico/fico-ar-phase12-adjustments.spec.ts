import * as fs from 'fs'
import * as path from 'path'

describe('FICO AR Phase 12 adjustments / reversals contract', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

    it('enhances the single postAdjustment path (no parallel engine)', () => {
        const ar = read('fico-accounts-receivable.service.ts')
        expect(ar).toMatch(/async postAdjustment\(/)
        expect(ar).toMatch(/resolveArAdjustmentReason/)
        expect(ar).toMatch(/WRITE_OFF/)
        expect(ar).toMatch(/approvedBy/)
        expect(ar).toMatch(/documentAttachments\.saveAttachment/)
        expect(ar).not.toMatch(/FicoArCreditMemoEngine/)
        expect(ar).not.toMatch(/hardcoded account code/)
    })

    it('implements controlled reversals for docs / payments / clearings', () => {
        const ar = read('fico-accounts-receivable.service.ts')
        expect(ar).toMatch(/async reverseDocument\(/)
        expect(ar).toMatch(/async reversePayment\(/)
        expect(ar).toMatch(/async reverseClearing\(/)
        expect(ar).toMatch(/owning source module/)
        expect(ar).toMatch(/clearingNeedsGlTransfer/)
        expect(ar).toMatch(/must not mint an unnecessary reversing journal/)
        expect(ar).toMatch(/AR_DOCUMENT_REVERSE/)
        expect(ar).toMatch(/AR_COLLECTION_REVERSE/)
        expect(ar).toMatch(/AR_CLEARING_REVERSE/)
    })

    it('exposes reason catalog, attachment, and reverse routes', () => {
        const controller = read('fico-accounts-receivable.controller.ts')
        expect(controller).toMatch(/adjustment-reasons/)
        expect(controller).toMatch(/documents\/:id\/reverse/)
        expect(controller).toMatch(/documents\/:id\/attachments/)
        expect(controller).toMatch(/payments\/:id\/reverse/)
        expect(controller).toMatch(/clearings\/:id\/reverse/)
    })

    it('keeps AR adjustment reason catalog in policy module', () => {
        const policy = read('fico-ar-adjustment.policy.ts')
        expect(policy).toMatch(/PRICE_ALLOWANCE/)
        expect(policy).toMatch(/BAD_DEBT_WRITE_OFF/)
        expect(policy).toMatch(/CUSTOMER_ADVANCE/)
        expect(policy).toMatch(/requiresApproval/)
        expect(policy).toMatch(/offsetTransactionKeys/)
    })
})
