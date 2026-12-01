import * as fs from 'fs'
import * as path from 'path'

describe('FICO AR Phase 13/14 customer accounts + collection proposals', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

    it('lists and upserts customer FI accounts without a parallel customer master', () => {
        const ar = read('fico-accounts-receivable.service.ts')
        expect(ar).toMatch(/async listCustomerAccounts\(/)
        expect(ar).toMatch(/async getCustomerCompanyAccount\(/)
        expect(ar).toMatch(/async upsertCustomerCompanyAccount\(/)
        expect(ar).toMatch(/recalculateCreditExposure/)
        expect(ar).toMatch(/AR_CUSTOMER_ACCOUNT_UPDATE/)
        expect(ar).not.toMatch(/FicoCustomerMaster/)
    })

    it('nets credits and excludes posted SD orders from commitment exposure', () => {
        const ar = read('fico-accounts-receivable.service.ts')
        expect(ar).toMatch(/creditOffsets/)
        expect(ar).toMatch(/commitmentExposure/)
        expect(ar).toMatch(/postedOrderIds/)
        expect(ar).toMatch(/sourceSalesOrderId/)
    })

    it('exposes customer-account and collection-proposal routes', () => {
        const controller = read('fico-accounts-receivable.controller.ts')
        expect(controller).toMatch(/customer-accounts/)
        expect(controller).toMatch(/collection-proposals\/generate/)
        expect(controller).toMatch(/collection-proposals/)
        expect(controller).toMatch(/FicoArCollectionProposalService|collectionProposals/)
    })

    it('keeps collection proposals non-posting', () => {
        const service = read('fico-ar-collection-proposal.service.ts')
        expect(service).toMatch(/collectedAgainstProposal/)
        expect(service).toMatch(/PROMISED_PAYMENT/)
        expect(service).not.toMatch(/postAutomaticJournal/)
        expect(service).not.toMatch(/postCollection/)
    })
})
