import * as fs from 'fs'
import * as path from 'path'

/**
 * Phase 13 — payment allocation / open-item clearing contract.
 * Guards against a third settlement engine and duplicate residual liability.
 */
describe('FICO AP Phase 13 allocation / clearing contract', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

    it('keeps a single payment + clearing path with residual transfer support', () => {
        const ap = read('fico-accounts-payable.service.ts')
        expect(ap).toMatch(/createResidualOpenItem/)
        expect(ap).toMatch(/reverseResidualTransfersForSource/)
        expect(ap).toMatch(/resolveApAllocationMode/)
        expect(ap).toMatch(/getOpenItemClearingHistory/)
        expect(ap).toMatch(/resetClearing/)
        expect(ap).toMatch(/AP_CLEARING_RESET/)
        // No parallel third allocation engine / unified settlement table writer
        expect(ap).not.toMatch(/ficoApSettlementAllocation\.create/)
        expect(ap).not.toMatch(/FicoApSettlementEngine/)
    })

    it('exposes clearing history and reset API routes', () => {
        const controller = read('fico-accounts-payable.controller.ts')
        expect(controller).toMatch(/open-items\/:id\/clearing-history/)
        expect(controller).toMatch(/clearings\/:id\/reset/)
    })

    it('derives open amount with residualTransferredOut', () => {
        const balance = read('fico-ap-open-item-balance.ts')
        expect(balance).toMatch(/residualTransferredOut/)
        expect(balance).toMatch(/RESIDUAL_ITEM/)
    })
})
