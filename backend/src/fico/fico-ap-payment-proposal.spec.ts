import * as fs from 'fs'
import * as path from 'path'

/**
 * Phase 10 — Payment proposals / payment runs architecture contract.
 */
describe('FICO AP Phase 10 payment proposals contract', () => {
    const root = path.join(__dirname)
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
    const schema = fs.readFileSync(
        path.join(__dirname, '..', '..', 'prisma', 'schema.prisma'),
        'utf8',
    )

    it('persists durable proposal and line models with reservation statuses', () => {
        expect(schema).toMatch(/model FicoApPaymentProposal/)
        expect(schema).toMatch(/model FicoApPaymentProposalLine/)
        expect(schema).toMatch(/reservationStatus/)
        expect(schema).toMatch(/paymentProposalId/)
        expect(schema).toMatch(/CONVERTED/)
    })

    it('orchestrates convert through existing postClearing and postPayment only', () => {
        const service = read('fico-ap-payment-proposal.service.ts')
        expect(service).toMatch(/accountsPayable\.postClearing/)
        expect(service).toMatch(/accountsPayable\.postPayment/)
        expect(service).not.toMatch(/postAutomaticJournal/)
        expect(service).not.toMatch(/ficoJournalEntry\.create/)
        expect(service).toMatch(/AP_PAYMENT_PROPOSAL_APPROVE/)
        expect(service).toMatch(/assertNoJournal/)
        expect(service).toMatch(/Cash discount is calculated on this proposal/)
    })

    it('exposes lifecycle APIs without replacing the eligibility preview', () => {
        const controller = read('fico-accounts-payable.controller.ts')
        expect(controller).toMatch(/payment-proposals\/preview/)
        expect(controller).toMatch(/paymentProposals\.generate/)
        expect(controller).toMatch(/paymentProposals\.approve/)
        expect(controller).toMatch(/paymentProposals\.convert/)
        expect(controller).toMatch(/getPaymentProposals/)
    })

    it('keeps soft reservation from mutating openAmount until convert', () => {
        const service = read('fico-ap-payment-proposal.service.ts')
        expect(service).toMatch(/reservationStatus: 'RESERVED'/)
        expect(service).toMatch(/releaseReservations/)
        // Eligibility may filter on openAmount; reservation must not write balances.
        expect(service).not.toMatch(/ficoApOpenItem\.update/)
        expect(service).not.toMatch(/ficoApOpenItem\.updateMany/)
    })
})
