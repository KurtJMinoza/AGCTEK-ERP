import * as fs from 'fs'
import * as path from 'path'

describe('FICO AP Phase 14 credit memo / debit adjustment contract', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

    it('enhances the single postAdjustment path (no parallel engine)', () => {
        const ap = read('fico-accounts-payable.service.ts')
        expect(ap).toMatch(/previewApAdjustment/)
        expect(ap).toMatch(/composeApAdjustmentPlan/)
        expect(ap).toMatch(/assertAdjustmentEligibleAmount/)
        expect(ap).toMatch(/resolveAdjustmentOffsetAccount/)
        expect(ap).toMatch(/RETURNED_GOODS/)
        expect(ap).toMatch(/inventory already reduced/)
        expect(ap).not.toMatch(/FicoApCreditMemoEngine/)
        expect(ap).not.toMatch(/editPostedInvoice/)
    })

    it('exposes preview, reason catalog, and attachment routes', () => {
        const controller = read('fico-accounts-payable.controller.ts')
        expect(controller).toMatch(/adjustment-reasons/)
        expect(controller).toMatch(/documents\/preview/)
        expect(controller).toMatch(/documents\/:id\/attachments/)
    })

    it('keeps reason catalog / GRIR routing in policy module', () => {
        const policy = read('fico-ap-adjustment.policy.ts')
        expect(policy).toMatch(/RETURNED_GOODS/)
        expect(policy).toMatch(/BUYER_DEBIT_MEMO/)
        expect(policy).toMatch(/SUPPLIER_ADDITIONAL_CHARGE/)
        expect(policy).toMatch(/GR_IR/)
    })
})
