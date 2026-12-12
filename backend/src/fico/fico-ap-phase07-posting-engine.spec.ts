import * as fs from 'fs'
import * as path from 'path'

/**
 * Phase 07 — Automatic Journal Entry Posting Engine
 * Architecture contract tests (no parallel AP posting engines).
 */
describe('FICO AP Phase 07 posting engine contract', () => {
    const root = path.join(__dirname)

    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

    it('routes AP financial events through the single accounting processor + journal engine', () => {
        const processor = read('fico-accounting-event-processor.service.ts')
        const ap = read('fico-accounts-payable.service.ts')
        const consumer = read('fico-accounting-consumer.service.ts')

        expect(consumer).toMatch(/@OnEvent\('accounting\.entry\.requested'/)
        expect(processor).toMatch(/accountsPayable\.postMatchedSupplierInvoice/)
        expect(processor).toMatch(/journal\.createFromAccountingEvent/)
        expect(ap).toMatch(/postAutomaticJournal/)
        expect(ap).not.toMatch(/ficoJournalEntry\.create\(/)
    })

    it('covers the Phase 07 logical AP event surface via existing handlers', () => {
        const ap = read('fico-accounts-payable.service.ts')
        const journal = read('fico-journal.service.ts')
        const grirListener = read('fico-grir-open-item.listener.ts')
        const catalog = [
            ap,
            journal,
            grirListener,
            read('fico-accounting-event-processor.service.ts'),
        ].join('\n')

        // Goods receipt journal + GR/IR subledger sync
        expect(journal).toMatch(/GoodsReceiptPosted/)
        expect(journal).toMatch(/GoodsReceiptReversed/)
        expect(grirListener).toMatch(/@OnEvent\('GoodsReceiptPosted'/)
        expect(grirListener).toMatch(/@OnEvent\('GoodsReceiptReversed'/)

        // Supplier invoice / credit / debit / advance / payment / clearing
        expect(ap).toMatch(/SupplierInvoiceMatched/)
        expect(ap).toMatch(/CREDIT_MEMO/)
        expect(ap).toMatch(/DEBIT_ADJUSTMENT/)
        expect(ap).toMatch(/ADVANCE/)
        expect(ap).toMatch(/postPayment|createPayment/)
        expect(ap).toMatch(/reversePayment|reverseDocument|reverseClearing/)
        expect(catalog).toMatch(/idempotencyKey/)
    })

    it('keeps two-way / service invoices off invented GR/IR clearing', () => {
        const ap = read('fico-accounts-payable.service.ts')
        expect(ap).toMatch(/usesGrIrClearing/)
        expect(ap).toMatch(/PURCHASE_EXPENSE/)
        expect(ap).toMatch(/accountingRoute/)
        expect(ap).toMatch(/Do not post GR\/IR clearing without a corresponding receipt accrual/)
        expect(ap).toMatch(/expense-only route \(Phase 07\.8\)/)
    })

    it('persists financial dimensions on automatic journal lines', () => {
        const types = read('fico-financial-posting.types.ts')
        const engine = read('fico-financial-posting.engine.ts')
        const ap = read('fico-accounts-payable.service.ts')
        expect(types).toMatch(/costCenterId\?:/)
        expect(types).toMatch(/profitCenterId\?:/)
        expect(types).toMatch(/branchId\?:/)
        expect(engine).toMatch(/costCenterId: line\.costCenterId/)
        expect(engine).toMatch(/branchId: line\.branchId/)
        expect(ap).toMatch(/resolveMatchedInvoiceDimensions/)
        expect(ap).toMatch(/sourceSupplierInvoiceId/)
        expect(ap).toMatch(/lifecycleStatus: 'REVERSED'/)
    })

    it('exposes controlled retry monitoring without unrestricted duplicate posting', () => {
        const events = read('fico-accounting-events.service.ts')
        const processor = read('fico-accounting-event-processor.service.ts')
        expect(events).toMatch(/retryEvent/)
        expect(processor).toMatch(/Cannot retry event in status/)
        expect(processor).toMatch(/Maximum retry attempts exceeded/)
        expect(processor).toMatch(/postingStatus: 'FAILED'/)
        expect(processor).toMatch(/postingStatus: 'PENDING'/)
    })
})
