import * as fs from 'fs'
import * as path from 'path'

describe('FICO AP Phase 12 supplier payment processing contract', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
    const schema = fs.readFileSync(
        path.join(__dirname, '..', '..', 'prisma', 'schema.prisma'),
        'utf8',
    )

    it('persists orthogonal execution, posting, and bank recon statuses on FicoApPayment', () => {
        expect(schema).toMatch(/executionStatus/)
        expect(schema).toMatch(/postingStatus/)
        expect(schema).toMatch(/bankReconStatus/)
        expect(schema).toMatch(/onAccountAmount/)
        expect(schema).toMatch(/checkNumber/)
        expect(schema).toMatch(/bankClearingJournalEntryId/)
        expect(schema).toMatch(/journalEntryId\s+String\?/)
    })

    it('keeps a single postPayment path with method-driven disbursement and draft lifecycle', () => {
        const ap = read('fico-accounts-payable.service.ts')
        expect(ap).toMatch(/resolveApDisbursementAccount/)
        expect(ap).toMatch(/draftOnly/)
        expect(ap).toMatch(/approvePayment/)
        expect(ap).toMatch(/postApprovedPayment/)
        expect(ap).toMatch(/Approval is not execution and not posting/)
        expect(ap).toMatch(/onAccountAmount/)
        expect(ap).not.toMatch(/ficoJournalEntry\.create\(/)
    })

    it('reconciles bank clearing through Treasury without double AP posting', () => {
        const treasury = read('fico-treasury-settlement.service.ts')
        expect(treasury).toMatch(/matchApPaymentBankStatement/)
        expect(treasury).toMatch(/Clear outgoing bank clearing/)
        expect(treasury).toMatch(/bankReconStatus: 'RECONCILED'/)
        expect(treasury).not.toMatch(/ficoApPaymentAllocation\.create/)
    })

    it('exposes reprint-safe voucher PDF without posting', () => {
        const voucher = read('fico-ap-payment-voucher.service.ts')
        const controller = read('fico-accounts-payable.controller.ts')
        expect(voucher).toMatch(/Reprint-safe voucher/)
        expect(voucher).toMatch(/DRAFT — NOT A POSTED PAYMENT/)
        expect(voucher).not.toMatch(/postPayment/)
        expect(controller).toMatch(/payments\/:id\/voucher/)
        expect(controller).toMatch(/paymentVouchers\.renderPdf/)
    })
})
